// Zed reference:
// - commit: e727080af232cec481bafb2d080585091c3f5db7
// - source: crates/vim/src/normal/repeat.rs and repeat/macro state in `state::VimGlobals`
// - translated concepts: record and replay the last change for `.`, including a
//   `RecordedSelection`-style visual action shape, plus named macro record/replay
// - intentional differences: dot-repeat and macros are both key-based — the
//   recorded keys are replayed back through the dispatcher (Vim's redo/record
//   buffers are likewise char buffers) — except insert-mode input VSCode
//   handled natively, recorded as its observed buffer effect. Visual actions
//   are modeled explicitly only for the actions currently implemented.

import type { InsertEdit } from "../native_insert_edit.js";
import { RegisterName } from "../registers.js";
import { IndentDirection } from "./indent.js";

// A single recorded keystroke for dot-repeat / macros. Recording is key-based
// (Vim's redo/record buffers are character buffers). The tag records *which
// dispatch path produced the key*, so replay can route each entry without
// re-deriving the mode it was recorded in:
// - [shortcut]: a key Vim dispatched (motion, operator, mode change, escape).
//   Replayed by feeding it back through [onKey].
// - [typed]: a character VSCode typed (or a `backspace`) while Vim let the key
//   pass through in insert/replace mode. Replayed through the VSCode default
//   handler ([editor.replayInsertKey]) so the exact native edit (auto-indent,
//   auto-close, …) is reproduced.
// - [edit]: what a key VSCode handled natively in insert/replace mode did to
//   the buffer, observed by the host (see [InsertEdit]). It supersedes the
//   key's [typed] entry, if any, because the native effect depends on editor
//   state that replay cannot reproduce (snippets, suggestions). Replayed by
//   applying the edit; [key] is kept for display only.
export type RecordedKey =
  | { kind: "shortcut"; key: string }
  | { kind: "typed"; key: string }
  | { kind: "edit"; key: string; edit: InsertEdit };

export function shortcutKey(key: string): RecordedKey {
  return { kind: "shortcut", key };
}

export function typedKey(key: string): RecordedKey {
  return { kind: "typed", key };
}

// Append the edit entry [entry], or, when [supersedesTyped], replace the
// trailing `typed` entry for the same key with it.
function recordInsertEditInto(keys: RecordedKey[], entry: RecordedKey & { kind: "edit" }, supersedesTyped: boolean): void {
  const last = keys[keys.length - 1];
  if (supersedesTyped && last?.kind === "typed" && last.key === entry.key) keys[keys.length - 1] = entry;
  else keys.push(entry);
}

type ReplayResult = void | Promise<void>;

function isPromiseLike(value: ReplayResult): value is Promise<void> {
  return value !== undefined && typeof (value as Promise<void>).then === "function";
}

function runSequentially<T>(
  values: readonly T[],
  run: (value: T) => ReplayResult,
  shouldStop: () => boolean = () => false,
  index = 0
): ReplayResult {
  for (let current = index; current < values.length; current++) {
    if (shouldStop()) return;
    const result = run(values[current]);
    if (isPromiseLike(result)) {
      return result.then(() => runSequentially(values, run, shouldStop, current + 1));
    }
  }
}

function finishReplay(result: ReplayResult, cleanup: () => void): ReplayResult {
  if (isPromiseLike(result)) return result.finally(cleanup);
  cleanup();
}

function runReplayWithCleanup(run: () => ReplayResult, cleanup: () => void): ReplayResult {
  try {
    return finishReplay(run(), cleanup);
  } catch (error) {
    cleanup();
    throw error;
  }
}

function isShortcutKey(entry: RecordedKey | undefined, key: string): boolean {
  return entry?.kind === "shortcut" && entry.key === key;
}

function recordedKeyText(entry: RecordedKey | undefined): string | undefined {
  return entry?.kind === "shortcut" ? entry.key : undefined;
}

export type RecordedSelection =
  | { type: "none" }
  | { type: "charwise"; rowDelta: number; columnDelta: number; endColumn: number }
  | { type: "visualLine"; rows: number }
  | { type: "visualBlock"; rows: number; side: "start" | "end" };

export type VisualRepeatAction =
  | { type: "indent"; direction: IndentDirection; count?: number }
  | { type: "delete" }
  | { type: "change"; insertedText: string }
  | { type: "replaceWithRegister"; registerName?: RegisterName };

export type RepeatAction =
  | { type: "keys"; keys: readonly RecordedKey[] }
  | { type: "visual"; selection: RecordedSelection; action: VisualRepeatAction };

export class RepeatState {
  private current: RecordedKey[] | undefined;
  private last: RepeatAction | undefined;
  private replaying = false;
  private abortRequested = false;
  // A visual change (`v…c`) cannot record its dot-repeat action until the
  // inserted text is known (on insert-exit). The selection geometry is captured
  // at change time and stashed here; [takePendingVisualChange] retrieves it when
  // the insert session ends to build the `change` visual action. Callers guard
  // on [isReplaying] before setting, like [recordVisualAction].
  private pendingVisualChange: RecordedSelection | undefined;

  isReplaying(): boolean {
    return this.replaying;
  }

  /** Stop feeding the remaining recorded keys of an in-flight `.` replay.
      Vim: when a replayed operator aborts (`cgn` with no match), the rest of
      the recording — typically insert-mode text — must not run as keys. */
  abortCurrentReplay(): void {
    if (this.replaying) this.abortRequested = true;
  }

  // Framework path: open a recording for any normal-mode chord. There is no
  // start-key list — the command declares dot-repeatability via its effect, and
  // [cancelCurrent] discards the recording when it turns out non-repeatable. The
  // count/register keys are recorded literally as typed, so no seed is needed.
  beginRecording(mode: string): void {
    if (this.current !== undefined || mode !== "normal") return;
    this.current = [];
  }

  recordKey(key: string): void {
    this.current?.push(shortcutKey(key));
  }

  // Record a passthrough character (VSCode typed it while Vim let the key pass
  // through in insert/replace mode). Extends the in-flight change recording so
  // `.` replays the insert via the default handler.
  recordTyped(key: string): void {
    this.current?.push(typedKey(key));
  }

  // Record a native key's observed effect (see [RecordedKey] "edit").
  recordInsertEdit(key: string, edit: InsertEdit, { supersedesTyped }: { supersedesTyped: boolean }): void {
    if (this.current !== undefined) recordInsertEditInto(this.current, { kind: "edit", key, edit }, supersedesTyped);
  }

  recordCompleted(keys: readonly RecordedKey[]): void {
    this.current = undefined;
    this.last = { type: "keys", keys: [...keys] };
  }

  cancelCurrent(): void {
    this.current = undefined;
  }

  recordVisualAction(selection: RecordedSelection, action: VisualRepeatAction): void {
    this.current = undefined;
    this.last = { type: "visual", selection, action };
  }

  setPendingVisualChange(selection: RecordedSelection): void {
    this.pendingVisualChange = selection;
  }

  takePendingVisualChange(): RecordedSelection | undefined {
    const selection = this.pendingVisualChange;
    this.pendingVisualChange = undefined;
    return selection;
  }

  clearPendingVisualChange(): void {
    this.pendingVisualChange = undefined;
  }

  maybeFinish({ mode, isPending }: { mode: string; isPending: boolean }): void {
    if (this.current === undefined) return;
    if (mode === "normal" && !isPending) {
      this.last = { type: "keys", keys: this.current };
      this.current = undefined;
    }
  }

  replay(
    count: number | undefined,
    { runKey, runVisualAction, registerName }: {
      runKey: (entry: RecordedKey) => ReplayResult;
      runVisualAction: (selection: RecordedSelection, action: VisualRepeatAction) => ReplayResult;
      registerName?: RegisterName;
    }
  ): ReplayResult {
    const last = this.last;
    if (last === undefined) return;
    this.replaying = true;
    const cleanup = () => {
      this.replaying = false;
      this.abortRequested = false;
    };
    return runReplayWithCleanup(() => {
      switch (last.type) {
        case "keys": {
          const countedKeys = count === undefined ? last.keys : keysWithCountOverride(last.keys, count);
          const registerKeys = registerName === undefined ? countedKeys : keysWithRegisterOverride(countedKeys, registerName);
          const keys = advanceNumberedPasteRepeat(registerKeys);
          const result = runSequentially(keys, runKey, () => this.abortRequested);
          const updateLast = () => {
            if (count !== undefined || keys !== last.keys) this.last = { type: "keys", keys: [...keys] };
          };
          return isPromiseLike(result) ? result.then(updateLast) : updateLast();
        }
        case "visual":
          return runVisualAction(last.selection, last.action);
      }
    }, cleanup);
  }
}

export type MacroRecordingStatus = {
  register: string;
  keys: readonly string[];
};

// Named macros (`q{reg}…q`, `@{reg}`, `@@`, `Q`). Like Vim's record buffer, a
// recording register accumulates every key typed while it is active and stores
// them as a key sequence; replay feeds those keys back through the dispatcher
// (the owner's [runKey], i.e. [onKey]) — the same mechanism `.` uses. Unlike
// dot-repeat, a macro is a verbatim transcript (counts, motions, mistakes), so
// keys are recorded directly rather than seeded from the pending chord.
export class MacroState {
  private recordingRegister: string | undefined;
  private currentKeys: RecordedKey[] = [];
  private readonly recorded = new Map<string, readonly RecordedKey[]>();
  private lastRecordedRegister: string | undefined;
  private lastReplayRegister: string | undefined;
  private replaying = false;

  isRecording(): boolean {
    return this.recordingRegister !== undefined;
  }

  isReplaying(): boolean {
    return this.replaying;
  }

  recordingStatus(): MacroRecordingStatus | undefined {
    return this.recordingRegister === undefined
      ? undefined
      : { register: this.recordingRegister, keys: this.currentKeys.map(entry => entry.key) };
  }

  startRecording(key: string): void {
    this.recordingRegister = key;
    this.currentKeys = [];
  }

  recordKey(key: string): void {
    if (this.recordingRegister !== undefined && !this.replaying) this.currentKeys.push(shortcutKey(key));
  }

  // Record a passthrough character into the active macro (see
  // [RepeatState.recordTyped]); replayed via the VSCode default handler.
  recordTyped(key: string): void {
    if (this.recordingRegister !== undefined && !this.replaying) this.currentKeys.push(typedKey(key));
  }

  // See [RepeatState.recordInsertEdit].
  recordInsertEdit(key: string, edit: InsertEdit, { supersedesTyped }: { supersedesTyped: boolean }): void {
    if (this.recordingRegister !== undefined && !this.replaying) {
      recordInsertEditInto(this.currentKeys, { kind: "edit", key, edit }, supersedesTyped);
    }
  }

  // Take [keys] back off the end of the recording when they are its last keys
  // (a typed count a commands-only remap used up; see [Vim.unrecordTypedPrefix]).
  unrecordTrailingKeys(keys: readonly string[]): void {
    if (this.recordingRegister === undefined || this.replaying) return;
    const start = this.currentKeys.length - keys.length;
    if (start < 0) return;
    const matches = keys.every((key, index) => {
      const entry = this.currentKeys[start + index];
      return entry.kind === "shortcut" && entry.key === key;
    });
    if (matches) this.currentKeys.length = start;
  }

  /** How many keys the active recording holds (0 when not recording). */
  recordedLength(): number {
    return this.recordingRegister === undefined ? 0 : this.currentKeys.length;
  }

  /** Drop what the active recording got after its first [length] keys. */
  truncateRecording(length: number): void {
    if (this.recordingRegister !== undefined && !this.replaying && length < this.currentKeys.length) {
      this.currentKeys.length = length;
    }
  }

  stopRecording(): { register: string; keys: readonly RecordedKey[] } | undefined {
    const register = this.recordingRegister;
    if (register === undefined) return undefined;
    this.recordingRegister = undefined;
    const keys = this.currentKeys;
    this.recorded.set(register, keys);
    this.lastRecordedRegister = register;
    this.currentKeys = [];
    return { register, keys };
  }

  replayRegisterKey(
    key: string,
    count: number,
    runKey: (entry: RecordedKey) => ReplayResult,
    replayCommandLine: (count: number) => ReplayResult
  ): ReplayResult {
    const register = key === "@" ? this.lastReplayRegister : key;
    if (register === undefined) return;
    // Vim `@:` (`:h @:`): replay the last command-line rather than recorded
    // keys; a following `@@` repeats the command line again. Execution lives
    // with the owner ([replayCommandLine]); the replaying flag still
    // suppresses recording, like a key replay, so a `:normal` inside the
    // repeated command does not re-record its keys. [lastReplayRegister] is
    // deliberately set before we know whether a command line exists: Neovim's
    // `do_execreg` updates `execreg_lastc` before its empty-command-line
    // check, so after a failing `@:` (E30) a following `@@` retries `:` and
    // errors again rather than re-running the previously replayed register
    // (Neovim-verified).
    if (register === ":") {
      this.lastReplayRegister = register;
      this.replaying = true;
      return runReplayWithCleanup(() => replayCommandLine(count), () => {
        this.replaying = false;
      });
    }
    return this.replay(register, count, runKey);
  }

  replayLast(count: number, runKey: (entry: RecordedKey) => ReplayResult): ReplayResult {
    const register = this.lastRecordedRegister;
    if (register === undefined) return;
    return this.replay(register, count, runKey);
  }

  private replay(register: string, count: number, runKey: (entry: RecordedKey) => ReplayResult): ReplayResult {
    const keys = this.recorded.get(register);
    if (keys === undefined) return;
    this.lastReplayRegister = register;
    this.replaying = true;
    const runCount = (index: number): ReplayResult => {
      if (index >= count) return;
      const result = runSequentially(keys, runKey);
      return isPromiseLike(result) ? result.then(() => runCount(index + 1)) : runCount(index + 1);
    };
    return runReplayWithCleanup(() => runCount(0), () => {
      this.replaying = false;
    });
  }
}

function keysWithRegisterOverride(keys: readonly RecordedKey[], registerName: RegisterName): readonly RecordedKey[] {
  const { index: afterCount } = consumeCount(keys, 0);
  if (isShortcutKey(keys[afterCount], '"')) return keys;
  return [...keys.slice(0, afterCount), shortcutKey('"'), shortcutKey(registerName), ...keys.slice(afterCount)];
}

function advanceNumberedPasteRepeat(keys: readonly RecordedKey[]): readonly RecordedKey[] {
  const { index: afterCount } = consumeCount(keys, 0);
  if (!isShortcutKey(keys[afterCount], '"')) return keys;
  const registerName = recordedKeyText(keys[afterCount + 1]);
  // A count may follow the register: typed (`"12p`), or from a counted `.`.
  const { index: afterRegisterCount } = consumeCount(keys, afterCount + 2);
  const command = recordedKeyText(keys[afterRegisterCount]);
  if (registerName === undefined || !/^\d$/.test(registerName) || (command !== "p" && command !== "P")) return keys;
  const nextRegister = String(Math.min(9, Number(registerName) + 1));
  return [...keys.slice(0, afterCount + 1), shortcutKey(nextRegister), ...keys.slice(afterCount + 2)];
}

function keysWithCountOverride(keys: readonly RecordedKey[], count: number): readonly RecordedKey[] {
  const { index: afterCount } = consumeCount(keys, 0);
  // A register, with its own count after it (`2"a3x`): keep the register,
  // drop both counts.
  if (isShortcutKey(keys[afterCount], '"') && keys[afterCount + 1] !== undefined) {
    const { index: afterRegisterCount } = consumeCount(keys, afterCount + 2);
    const register = keys.slice(afterCount, afterCount + 2);
    return [...register, ...keysWithCountOverride(keys.slice(afterRegisterCount), count)];
  }
  const afterPrefix = afterCount;
  const firstCommand = keys[afterPrefix];
  const firstCommandKey = recordedKeyText(firstCommand);
  if (firstCommand === undefined || firstCommandKey === undefined) return keys;

  if (firstCommandKey === "ctrl-a" || firstCommandKey === "ctrl-x") {
    return withCountPrefix([firstCommand, ...keys.slice(afterPrefix + 1)], count);
  }

  if (isOperatorKey(firstCommandKey)) {
    const { index: afterMotionCount } = consumeCount(keys, afterPrefix + 1);
    const motionKey = keys[afterMotionCount];
    if (motionKey === undefined) return withCountPrefix(keys.slice(afterPrefix), count);
    return withCountPrefix([firstCommand, motionKey, ...keys.slice(afterMotionCount + 1)], count);
  }

  return withCountPrefix(keys.slice(afterPrefix), count);
}

function consumeCount(keys: readonly RecordedKey[], start: number): { index: number } {
  let index = start;
  while (index < keys.length && isDigitShortcut(keys[index])) index++;
  return { index };
}

function isDigitShortcut(entry: RecordedKey | undefined): boolean {
  const text = recordedKeyText(entry);
  return text !== undefined && /^\d$/.test(text);
}

function withCountPrefix(keys: readonly RecordedKey[], count: number): readonly RecordedKey[] {
  return count === 1 ? keys : [...[...String(count)].map(shortcutKey), ...keys];
}

function isOperatorKey(key: string): boolean {
  return key === "d" || key === "c" || key === "y";
}
