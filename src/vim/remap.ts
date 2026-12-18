// VSCodeVim compatibility reference:
// - source: VSCodeVim `src/configuration/iconfiguration.ts` `IKeyRemapping`
// - translated concepts: leader normalization and mode-specific key remapping
// - intentional differences: this is a focused compatibility layer, not a full vimrc
//   remapper. It supports exact `before` -> `after` / `commands` mappings first.

import type { Handler, HandlerEnv, HandlerState, HandleResult, KeyAction, KeyToDispatch, RemapChain } from "./key_handler.js";
import { cloneHandlerState } from "./key_handler.js";
import { NoopKey, normalizeKey, normalizeRemappings } from "./config.js";
import type { NormalizedRemapping, WhenEvaluator, VimConfiguration, VimRemapMode } from "./config.js";

const alwaysActiveWhenEvaluator: WhenEvaluator = () => true;

export type DebugRemapConflict = {
  mode: VimRemapMode;
  shorter: readonly string[];
  longer: readonly string[];
};

export type Remaps = {
  configuration: VimConfiguration;
  mappingsByMode: Record<VimRemapMode, readonly NormalizedRemapping[]>;
};

type PendingRemap = {
  keys: readonly string[];
  ambiguousMapping: NormalizedRemapping | undefined;
  // The count/register typed before the lhs ([remapAfterPrefix]), replayed
  // ahead of whatever the remap emits.
  prefixKeys: readonly string[];
};

const noPrefix: readonly string[] = [];

export function createRemaps(configuration: VimConfiguration): Remaps {
  const mappingsByMode: Record<VimRemapMode, readonly NormalizedRemapping[]> = {
    normal: normalizeRemappings(configuration.leader, configuration.normalModeKeyBindings, true)
      .concat(normalizeRemappings(configuration.leader, configuration.normalModeKeyBindingsNonRecursive, false)),
    insert: normalizeRemappings(configuration.leader, configuration.insertModeKeyBindings, true)
      .concat(normalizeRemappings(configuration.leader, configuration.insertModeKeyBindingsNonRecursive, false)),
    visual: normalizeRemappings(configuration.leader, configuration.visualModeKeyBindings, true)
      .concat(normalizeRemappings(configuration.leader, configuration.visualModeKeyBindingsNonRecursive, false)),
    visualLine: normalizeRemappings(configuration.leader, configuration.visualModeKeyBindings, true)
      .concat(normalizeRemappings(configuration.leader, configuration.visualModeKeyBindingsNonRecursive, false)),
    visualBlock: normalizeRemappings(configuration.leader, configuration.visualModeKeyBindings, true)
      .concat(normalizeRemappings(configuration.leader, configuration.visualModeKeyBindingsNonRecursive, false)),
    operatorPending: normalizeRemappings(configuration.leader, configuration.operatorPendingModeKeyBindings, true)
      .concat(normalizeRemappings(configuration.leader, configuration.operatorPendingModeKeyBindingsNonRecursive, false)),
    commandLine: normalizeRemappings(configuration.leader, configuration.commandLineModeKeyBindings, true)
      .concat(normalizeRemappings(configuration.leader, configuration.commandLineModeKeyBindingsNonRecursive, false)),
  };
  return { configuration, mappingsByMode };
}

export function debugRemapConflicts(remaps: Remaps): readonly DebugRemapConflict[] {
  return debugRemapConflictsFromMappings(remaps.mappingsByMode);
}

export function remapHandler(remaps: Remaps, mode: VimRemapMode): Handler<void> {
  return (key, state) => {
    // A key flagged non-remappable (the output of a non-recursive mapping, or
    // the lhs-prefix of a recursive one — see [keysAction]/[mappingAction])
    // must not start a fresh remap; let it fall through unremapped.
    if (!state.allowRemap) return { type: "unhandled" };
    return handleRemapKey(remaps, mode, key, state, { keys: [], ambiguousMapping: undefined, prefixKeys: noPrefix });
  };
}

// A remap claiming the first key after a typed count (see [prefixHandler]);
// undefined when no remap starts with [key]. The claimed expansion replays
// [typedPrefix] ahead of its rhs keys, unremapped and unrecorded (the keys were
// recorded when typed), so `2` + `x` with `x -> dd` runs `2dd`. A rhs of
// commands only runs them [count] times instead, like VSCodeVim (replaying the
// count would leave it pending), and the count leaves the recordings
// ([HandlerState.consumeTypedPrefix]), as a commands-only mapping records
// nothing. A `<Nop>` rhs keeps the count pending, as in Neovim.
export function remapAfterPrefix(
  remaps: Remaps,
  mode: VimRemapMode,
  key: string,
  state: HandlerState,
  typedPrefix: readonly string[]
): HandleResult<void> | undefined {
  if (!state.allowRemap) return undefined;
  const result = handleRemapKey(remaps, mode, key, state, { keys: [], ambiguousMapping: undefined, prefixKeys: typedPrefix });
  return result.type === "unhandled" ? undefined : result;
}

// Whether a parse result is a user remap claiming the key (its expansion, or a
// pending multi-key remap), as opposed to a built-in command. Remapped keys are
// not recorded for macros/dot-repeat: their expansion is, as it re-dispatches.
export function isRemapClaim(result: HandleResult<void>): boolean {
  switch (result.type) {
    case "run":
      return result.action.type !== "effect" && result.action.fromRemap === true;
    case "conflict":
      return result.accepted.type !== "effect" && result.accepted.fromRemap === true;
    case "handler":
      return result.handlerEnvs.length > 0 && result.handlerEnvs.every(env => env.state.remapKeys.length > 0);
    default:
      return false;
  }
}

export function hasRemapStartingWith(
  remaps: Remaps,
  mode: VimRemapMode,
  key: string,
  whenEvaluator: WhenEvaluator = alwaysActiveWhenEvaluator
): boolean {
  return remaps.mappingsByMode[mode]
    .filter(mapping => whenEvaluator(mapping.when))
    .some(mapping => mapping.before[0] === normalizeKey(key, remaps.configuration.leader));
}

export function handleKeyOverride(remaps: Remaps, key: string): boolean | undefined {
  return remaps.configuration.handleKeys[normalizeKey(key, remaps.configuration.leader)];
}

export function pendingRemapInsertText(handlerEnvs: readonly HandlerEnv<void>[]): string | undefined {
  const keys = handlerEnvs[0]?.state.remapKeys;
  const key = keys?.[keys.length - 1];
  if (key === undefined) return undefined;
  if (key === "space") return " ";
  return key.length === 1 ? key : undefined;
}

function handleRemapKey(
  remaps: Remaps,
  mode: VimRemapMode,
  key: string,
  state: HandlerState,
  pending: PendingRemap
): HandleResult<void> {
  const keys = [...pending.keys, key];
  const mappings = remaps.mappingsByMode[mode].filter(mapping => state.whenEvaluator(mapping.when));
  const exact = findLast(mappings, mapping => sameKeys(mapping.before, keys));
  const hasLongerMatch = mappings.some(mapping => isPrefix(keys, mapping.before) && !sameKeys(mapping.before, keys));

  if (exact !== undefined) {
    if (hasLongerMatch) {
      return {
        type: "conflict",
        accepted: mappingAction(state, exact, pending.prefixKeys),
        pending: [
          {
            handler: (key, handlerState) =>
              handleRemapKey(remaps, mode, key, handlerState, { keys, ambiguousMapping: exact, prefixKeys: pending.prefixKeys }),
            state: { ...cloneHandlerState(state), remapKeys: keys },
          },
        ],
      };
    }
    return { type: "run", action: mappingAction(state, exact, pending.prefixKeys) };
  }

  if (hasLongerMatch) {
    const handlerEnv = {
      handler: (key: string, handlerState: HandlerState) =>
        handleRemapKey(remaps, mode, key, handlerState, {
          keys,
          ambiguousMapping: pending.ambiguousMapping,
          prefixKeys: pending.prefixKeys,
        }),
      state: { ...cloneHandlerState(state), remapKeys: keys },
    };
    if (pending.keys.length === 0) {
      return {
        type: "conflict",
        accepted: keysAction(state, keys, { allowRemapForFirstKey: false, prefixKeys: pending.prefixKeys }),
        pending: [handlerEnv],
      };
    }
    return { type: "handler", handlerEnvs: [handlerEnv] };
  }

  if (pending.keys.length > 0) {
    if (pending.ambiguousMapping !== undefined) {
      // The generic key executor owns replaying the buffered suffix when it is
      // in use. The direct legacy Vim remap path still needs the explicit
      // replay payload returned here until it is migrated onto KeyExecutor.
      return {
        type: "run",
        action: sequenceAction(state, [
          mappingAction(state, pending.ambiguousMapping, pending.prefixKeys),
          keysAction(state, keys.slice(pending.ambiguousMapping.before.length), {
            allowRemapForFirstKey: true,
            prefixKeys: noPrefix,
          }),
        ]),
      };
    }
    return { type: "run", action: keysAction(state, keys, { allowRemapForFirstKey: false, prefixKeys: pending.prefixKeys }) };
  }

  return { type: "unhandled" };
}

function mappingAction(state: HandlerState, mapping: NormalizedRemapping, prefixKeys: readonly string[]): KeyAction<void> {
  const skipFirstRecursiveKey = mapping.recursive && isPrefixOrEqual(mapping.before, mapping.after);
  const after = mapping.after.filter(key => key !== NoopKey);
  // A commands-only rhs consumes the prefix (see [remapAfterPrefix]).
  const consumesPrefix = prefixKeys.length > 0 && after.length === 0 && mapping.commands.length > 0;
  const consumeTypedPrefix = state.consumeTypedPrefix;
  return sequenceAction(state, [
    ...(consumesPrefix && consumeTypedPrefix !== undefined
      ? [{ type: "effect" as const, mode: state.mode, run: () => consumeTypedPrefix(prefixKeys) }]
      : []),
    {
      type: "keys",
      mode: state.mode,
      keys: [
        ...(consumesPrefix ? [] : replayedPrefix(state, prefixKeys)),
        ...after.map((key, index) => ({
          key,
          allowRemap: mapping.recursive && !(skipFirstRecursiveKey && index === 0),
          remapChain: expansionChain(state),
        })),
      ],
    },
    {
      type: "commands",
      mode: state.mode,
      commands: consumesPrefix ? repeated(mapping.commands, typedCount(prefixKeys)) : mapping.commands,
    },
  ]);
}

function keysAction(
  state: HandlerState,
  keys: readonly string[],
  { allowRemapForFirstKey, prefixKeys }: { allowRemapForFirstKey: boolean; prefixKeys: readonly string[] }
): KeyAction<void> {
  return {
    type: "keys",
    mode: state.mode,
    keys: [
      ...replayedPrefix(state, prefixKeys),
      ...keys.map((key, index) => ({ key, allowRemap: allowRemapForFirstKey || index > 0, remapChain: expansionChain(state) })),
    ],
    fromRemap: true,
  };
}

// The count in typed prefix keys (digits only, see [prefixHandler]).
function typedCount(prefixKeys: readonly string[]): number {
  const count = Number(prefixKeys.filter(key => /^\d$/.test(key)).join(""));
  return Number.isInteger(count) && count > 0 ? count : 1;
}

function repeated<T>(items: readonly T[], count: number): readonly T[] {
  return Array.from({ length: count }, () => items).flat();
}

function replayedPrefix(state: HandlerState, prefixKeys: readonly string[]): readonly KeyToDispatch[] {
  return prefixKeys.map(key => ({ key, allowRemap: false, alreadyRecorded: true, remapChain: expansionChain(state) }));
}

function expansionChain(state: HandlerState): RemapChain {
  const chain = state.remapChain ?? { depth: 0, macroStart: 0 };
  return { ...chain, depth: chain.depth + 1 };
}

function sequenceAction(state: HandlerState, actions: readonly KeyAction<void>[]): KeyAction<void> {
  return { type: "sequence", mode: state.mode, actions, fromRemap: true };
}

function sameKeys(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((key, index) => key === right[index]);
}

function isPrefix(prefix: readonly string[], full: readonly string[]): boolean {
  return prefix.length < full.length && prefix.every((key, index) => key === full[index]);
}

function findLast<T>(items: readonly T[], predicate: (item: T) => boolean | undefined): T | undefined {
  for (let index = items.length - 1; index >= 0; index--) {
    if (predicate(items[index])) return items[index];
  }
  return undefined;
}

function debugRemapConflictsFromMappings(
  mappingsByMode: Record<VimRemapMode, readonly NormalizedRemapping[]>
): readonly DebugRemapConflict[] {
  const conflicts: DebugRemapConflict[] = [];
  for (const [mode, mappings] of Object.entries(mappingsByMode) as [VimRemapMode, readonly NormalizedRemapping[]][]) {
    for (const shorter of mappings) {
      for (const longer of mappings) {
        if (shorter === longer) continue;
        if (isPrefixOrEqual(shorter.before, longer.before) && shorter.before.length < longer.before.length) {
          conflicts.push({ mode, shorter: shorter.before, longer: longer.before });
        }
      }
    }
  }
  return conflicts;
}

function isPrefixOrEqual(prefix: readonly string[], full: readonly string[]): boolean {
  return prefix.length <= full.length && prefix.every((key, index) => key === full[index]);
}
