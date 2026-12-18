import {
  Handler,
  HandlerEnv,
  HandleResult,
  HandlerState,
  cloneHandlerState,
  handler,
  invalid,
} from "./key_handler.js";
import { parseRegisterName } from "./registers.js";

// Count/register prefix transformer. It accumulates the in-progress count in
// the env's [HandlerState.countText] (so it is observable on the active handler
// env, e.g. for status and for mirroring to the legacy dispatcher) and the
// selected register in [HandlerState.register]. On the first non-prefix key it
// applies the count to [repeat], clears [countText], and delegates to
// [underlying]. A count typed before the register multiplies one typed after it
// (`2"a3x` deletes 6), as in Vim.
//
// [remapAfterPrefix] lets a user remap claim that first non-prefix key after a
// count, as Vim does (`2x` with `x` mapped runs `2` + the rhs): given the typed
// count keys ([HandlerState.typedPrefix]), it returns the remap's result, or
// undefined when no remap starts with the key. The root handlers yield to
// remaps the same way at a fresh chord; only the top-level grammars pass it (an
// operator's operand count, as in `d2x`, is not followed by remaps). After a
// register it is not consulted, like VSCodeVim (Vim would remap `"ax`): the
// common `nmap d "_d` would otherwise remap its own `d` without end.
export type RemapAfterPrefix<T> = (key: string, state: HandlerState, typedPrefix: readonly string[]) => HandleResult<T> | undefined;

export function prefixHandler<T>(underlying: Handler<T>, remapAfterPrefix?: RemapAfterPrefix<T>): Handler<T> {
  return (key, state) => {
    if (/^\d$/.test(key) && (key !== "0" || state.countText.length > 0)) {
      const startingCount = state.countText.length === 0;
      return handler([
        {
          handler: prefixHandler(underlying, remapAfterPrefix),
          state: {
            ...withTypedKey(state, key),
            countText: `${state.countText}${key}`,
            operatorDepth: startingCount ? state.operatorDepth + 1 : state.operatorDepth,
          },
        },
      ]);
    }

    if (key === '"' && state.register === undefined) {
      return handler([waitingForRegisterEnv(underlying, incrementOperatorDepth(withTypedKey(stateWithAppliedCount(state), key)), remapAfterPrefix)]);
    }

    const typedPrefix = state.typedPrefix ?? [];
    if (remapAfterPrefix !== undefined && typedPrefix.length > 0 && state.register === undefined) {
      const remapped = remapAfterPrefix(key, state, typedPrefix);
      if (remapped !== undefined) return remapped;
    }

    return underlying(key, { ...stateWithAppliedCount(state), typedPrefix: undefined });
  };
}

function waitingForRegisterEnv<T>(underlying: Handler<T>, state: HandlerState, remapAfterPrefix: RemapAfterPrefix<T> | undefined): HandlerEnv<T> {
  return {
    handler: (key, registerState) => {
      const register = parseRegisterName(key);
      if (register === undefined) return invalid();
      return handler([
        {
          handler: prefixHandler(underlying, remapAfterPrefix),
          state: { ...withTypedKey(registerState, key), register },
        },
      ]);
    },
    state: cloneHandlerState(state),
  };
}

function withTypedKey(state: HandlerState, key: string): HandlerState {
  return { ...cloneHandlerState(state), typedPrefix: [...(state.typedPrefix ?? []), key] };
}

function stateWithAppliedCount(state: HandlerState): HandlerState {
  if (state.countText.length === 0) return state;
  return {
    ...cloneHandlerState(state),
    repeat: state.repeat * Number(state.countText),
    countText: "",
    hasCount: true,
  };
}

function incrementOperatorDepth(state: HandlerState): HandlerState {
  return {
    ...cloneHandlerState(state),
    operatorDepth: state.operatorDepth + 1,
  };
}
