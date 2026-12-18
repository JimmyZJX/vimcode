// A count or register typed before a mapped key: Vim applies the mapping and
// keeps the prefix in front of its rhs (`2x` with `x -> dd` runs `2dd`).
import { RemapTimeoutKey } from "./config.js";
import type { VimConfiguration } from "./config.js";
import { InMemoryVimEditor } from "./editor.js";
import type { VimSystemClipboard } from "./registers.js";
import { Vim, runKeys } from "./vim.js";

const lines = "l1\nl2\nl3\nl4\nl5\nl6";

function setup(configuration: Partial<VimConfiguration>, text = lines) {
  const editor = new InMemoryVimEditor(text);
  return { editor, vim: new Vim(editor, configuration) };
}

function head(editor: InMemoryVimEditor): { row: number; column: number } {
  const selection = editor.getSelections()[0] as any;
  return selection.cursor ?? selection.head;
}

const xDeletesLines: Partial<VimConfiguration> = {
  normalModeKeyBindingsNonRecursive: [{ before: ["x"], after: ["d", "d"] }],
};

describe("count before a mapped key", () => {
  it("runs the mapping with the count, and . repeats it", () => {
    const { editor, vim } = setup(xDeletesLines);
    runKeys(vim, ["2", "x"]);
    expect(editor.getText()).toBe("l3\nl4\nl5\nl6");
    runKeys(vim, ["."]);
    expect(editor.getText()).toBe("l5\nl6");
    expect(vim.status.pending).toBe(false);
  });

  it("records the count once in a macro", () => {
    const { editor, vim } = setup({ normalModeKeyBindings: [{ before: ["x"], after: ["d", "d"] }] });
    runKeys(vim, ["q", "a", "2", "x", "q"]);
    expect(vim.readRegister("a")).toBe("2dd");
    runKeys(vim, ["@", "a"]);
    expect(editor.getText()).toBe("l5\nl6");
  });

  it("runs a commands-only mapping count times, and uses the count up", () => {
    const { editor, vim } = setup(
      { normalModeKeyBindingsNonRecursive: [{ before: ["K"], commands: [{ command: "test.hover" }] }] },
      "abcdef"
    );
    runKeys(vim, ["2", "K"]);
    expect(editor.nativeCommands.map(command => command.command)).toEqual(["test.hover", "test.hover"]);
    expect(vim.status.pending).toBe(false);
    runKeys(vim, ["x"]);
    expect(editor.getText()).toBe("bcdef");
  });

  it("applies to a multi-key mapping", () => {
    const { editor, vim } = setup({ normalModeKeyBindingsNonRecursive: [{ before: ["Z", "w"], after: ["d", "d"] }] });
    runKeys(vim, ["2", "Z", "w"]);
    expect(editor.getText()).toBe("l3\nl4\nl5\nl6");
  });

  it("is dropped when the mapping times out on an unbound key", () => {
    const { editor, vim } = setup({ normalModeKeyBindingsNonRecursive: [{ before: ["Z", "w"], after: ["d", "d"] }] });
    runKeys(vim, ["2", "Z", RemapTimeoutKey, "j"]);
    expect(editor.getText()).toBe(lines);
    expect(head(editor)).toEqual({ row: 1, column: 0 });
  });

  it("goes to the built-in command when the mapping does not match", () => {
    const { editor, vim } = setup({ normalModeKeyBindingsNonRecursive: [{ before: ["g", "x"], after: ["d", "d"] }] });
    runKeys(vim, ["2", "g", "j"]);
    expect(head(editor)).toEqual({ row: 2, column: 0 });
    runKeys(vim, ["2", "d", "d"]);
    expect(editor.getText()).toBe("l1\nl2\nl5\nl6");
  });

  it("is not remapped inside a non-recursive rhs", () => {
    const { editor, vim } = setup(
      { normalModeKeyBindingsNonRecursive: [{ before: ["x"], after: ["d", "d"] }, { before: ["y"], after: ["2", "x"] }] },
      "abcdef"
    );
    runKeys(vim, ["y"]);
    expect(editor.getText()).toBe("cdef");
  });
});

// Unlike Vim, and like VSCodeVim, a mapping does not apply after a typed
// register: `nmap d "_d` would otherwise remap its own `d` without end.
describe("register before a mapped key", () => {
  it("runs the built-in command", () => {
    const { vim } = setup({ normalModeKeyBindingsNonRecursive: [{ before: ["Y"], after: ["y", "y"] }] });
    runKeys(vim, ['"', "a", "Y"]);
    expect(vim.readRegister("a")).toBe("l1");
    runKeys(vim, ["2", '"', "c", "Y"]);
    expect(vim.readRegister("c")).toBe("l1\nl2");
  });

  it('keeps a typed register for d with d -> "_d', () => {
    const { editor, vim } = setup({ normalModeKeyBindingsNonRecursive: [{ before: ["d"], after: ['"', "_", "d"] }] });
    runKeys(vim, ["y", "y", "j", '"', "b", "d", "d"]);
    expect(editor.getText()).toBe("l1\nl3\nl4\nl5\nl6");
    expect(vim.readRegister("b")).toBe("l2\n");
    expect(vim.readRegister(undefined)).toBe("l2\n");
  });

  it('lets recursive d -> "_d and y -> "ay work', () => {
    const { editor, vim } = setup({
      normalModeKeyBindings: [{ before: ["d"], after: ['"', "_", "d"] }, { before: ["y"], after: ['"', "a", "y"] }],
    });
    runKeys(vim, ["y", "y", "d", "d"]);
    expect(editor.getText()).toBe("l2\nl3\nl4\nl5\nl6");
    expect(vim.readRegister("a")).toBe("l1\n");
    expect(vim.mode).toBe("normal");
    expect(vim.status.pending).toBe(false);
  });
});

describe("visual mode", () => {
  const xMovesDown: Partial<VimConfiguration> = {
    visualModeKeyBindingsNonRecursive: [{ before: ["x"], after: ["j"] }],
  };

  it("applies a count before a mapped key", () => {
    const { editor, vim } = setup(xMovesDown);
    runKeys(vim, ["v", "2", "x"]);
    expect(vim.mode).toBe("visual");
    expect(head(editor)).toEqual({ row: 2, column: 0 });
  });

  it("records a count and mapped key as the count and expansion", () => {
    const { vim } = setup(xMovesDown);
    runKeys(vim, ["q", "b", "v", "2", "x", "d", "q"]);
    expect(vim.readRegister("b")).toBe("v2jd");
  });
});

// The cases below came from a review; their expectations are Neovim's
// (checked with `nvim --headless -u NONE`).
const fortyLines = Array.from({ length: 40 }, (_, i) => `l${i + 1}`).join("\n");
const alpha = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

function setupForty(configuration: Partial<VimConfiguration>, text = fortyLines) {
  return setup(configuration, text);
}

describe("single-key mapping on a built-in prefix key, after a count", () => {
  it("fixture test_remap_recursion: 3y runs 32\"_x immediately", () => {
    const { editor, vim } = setupForty({
      normalModeKeyBindingsNonRecursive: [{ before: ["x"], after: ["\"", "_", "x"] }],
      normalModeKeyBindings: [{ before: ["y"], after: ["2", "x"] }],
    }, alpha);
    runKeys(vim, ["3", "y"]);
    expect(vim.status.pending).toBe(false);
    expect(editor.getText()).toBe(alpha.slice(32));
  });

  it("nnoremap c \"_c: 2cw uses the mapping regardless of typing speed", () => {
    const { editor, vim } = setupForty({ normalModeKeyBindingsNonRecursive: [{ before: ["c"], after: ["\"", "_", "c"] }] }, "aa bb cc dd ee");
    runKeys(vim, ["y", "i", "w", "2", "c", "w", "X", "escape"]);
    expect(editor.getText()).toBe("Xcc dd ee");
    expect(vim.readRegister(undefined)).toBe("aa");
  });

  it("nnoremap d \"_d: qa2dwq records the whole command and . repeats it", () => {
    const { editor, vim } = setupForty({ normalModeKeyBindingsNonRecursive: [{ before: ["d"], after: ["\"", "_", "d"] }] }, "aa bb cc dd ee ff gg hh");
    runKeys(vim, ["q", "a", "2", "d", "w", "q", "."]);
    expect(vim.status.pending).toBe(false);
    expect(editor.getText()).toBe("ee ff gg hh");
  });
});

describe("recording keys typed after a count", () => {
  it("nnoremap 0 ^: qa10xq records 10x, and . repeats 10x", () => {
    const { editor, vim } = setupForty({ normalModeKeyBindingsNonRecursive: [{ before: ["0"], after: ["^"] }] }, alpha);
    runKeys(vim, ["q", "a", "1", "0", "x", "q"]);
    expect(vim.readRegister("a")).toBe("10x");
    runKeys(vim, ["."]);
    expect(editor.getText()).toBe(alpha.slice(20));
  });

  it("a register name that starts a mapping, after a count, is recorded", () => {
    const { vim } = setupForty({ normalModeKeyBindingsNonRecursive: [{ before: ["a"], after: ["l"] }] });
    runKeys(vim, ["q", "q", "2", "\"", "a", "y", "y", "q"]);
    expect(vim.readRegister("q")).toBe("2\"ayy");
  });
});

describe("prefix bookkeeping", () => {
  it("2\"a3x with x mapped runs the built-in x 6 times", () => {
    const { editor, vim } = setupForty({ normalModeKeyBindingsNonRecursive: [{ before: ["x"], after: ["d", "d"] }] }, alpha);
    runKeys(vim, ["2", "\"", "a", "3", "x"]);
    expect(editor.getText()).toBe(alpha.slice(6));
  });

  it("pendingDepth after a count does not depend on whether mappings exist", () => {
    const { vim } = setupForty({ normalModeKeyBindingsNonRecursive: [{ before: ["x"], after: ["d", "d"] }] });
    runKeys(vim, ["2"]);
    expect(vim.status.pendingDepth).toBe(1);
  });

  it("a remap table change drops a pending count's stale mapping", () => {
    const { editor, vim } = setupForty({ normalModeKeyBindingsNonRecursive: [{ before: ["x"], after: ["d", "d"] }] });
    runKeys(vim, ["2"]);
    vim.setConfiguration({ normalModeKeyBindingsNonRecursive: [] });
    runKeys(vim, ["x"]);
    expect(editor.getText().split("\n").length).toBe(40);
  });

  it("recursive rhs: the first rhs key stays remappable after a replayed count", () => {
    const { editor, vim } = setupForty({
      normalModeKeyBindings: [{ before: ["x"], after: ["d", "d"] }],
      normalModeKeyBindingsNonRecursive: [{ before: ["d"], after: ["\"", "_", "d"] }],
    });
    runKeys(vim, ["y", "i", "w", "2", "x"]);
    expect(editor.getText().split("\n").length).toBe(38);
    expect(vim.readRegister(undefined)).toBe("l1");
    expect(vim.status.pending).toBe(false);
  });
});

describe("nested expansions", () => {
  it('apply after a count inside a recursive rhs: nmap x 2dd + nnoremap d "_d', () => {
    const { editor, vim } = setup({
      normalModeKeyBindings: [{ before: ["x"], after: ["2", "d", "d"] }],
      normalModeKeyBindingsNonRecursive: [{ before: ["d"], after: ['"', "_", "d"] }],
    });
    runKeys(vim, ["y", "i", "w", "x"]);
    expect(editor.getText()).toBe("l3\nl4\nl5\nl6");
    expect(vim.readRegister(undefined)).toBe("l1");
    expect(vim.status.pending).toBe(false);
  });

  it("stop with E223 without touching . or the macro", () => {
    const { editor, vim } = setup({ normalModeKeyBindings: [{ before: ["x"], after: ["2", "x"] }] });
    runKeys(vim, ["q", "a", "d", "d", "x", "q"]);
    expect(vim.readRegister("a")).toBe("dd");
    runKeys(vim, ["j", "."]);
    expect(editor.getText()).toBe("l2\nl4\nl5\nl6");
    expect(vim.status.pending).toBe(false);
  });

  it("stop with E223 before the next key of a mutually recursive pair", () => {
    const { editor, vim } = setup({
      normalModeKeyBindings: [{ before: ["a"], after: ["b", "j"] }, { before: ["b"], after: ["a", "j"] }],
    });
    runKeys(vim, ["a"]);
    expect(vim.status.commandStatus).toEqual({ kind: "error", message: "E223: Recursive mapping" });
    expect(head(editor)).toEqual({ row: 0, column: 0 });
  });

  it("stop with E223 keeping the last change when every key of the chain is mapped", () => {
    const { editor, vim } = setup({
      normalModeKeyBindings: [{ before: ["a"], after: ["b", "j"] }, { before: ["b"], after: ["a", "j"] }],
    });
    runKeys(vim, ["d", "d", "a", "."]);
    expect(editor.getText()).toBe("l3\nl4\nl5\nl6");
  });

  it("count nesting depth, not expansions: a long flat rhs runs in full", () => {
    const { editor, vim } = setup({
      normalModeKeyBindings: [{ before: ["Q"], after: Array.from({ length: 1100 }, () => "k") }],
      normalModeKeyBindingsNonRecursive: [{ before: ["k"], after: ["l"] }],
    }, "a".repeat(1200));
    runKeys(vim, ["Q"]);
    expect(head(editor)).toEqual({ row: 0, column: 1100 });
    expect(vim.status.commandStatus).toBeUndefined();
  });

  it("stop with E223 when a mapping keeps expanding into itself", () => {
    const { editor, vim } = setup({ normalModeKeyBindings: [{ before: ["x"], after: ["2", "x"] }] });
    runKeys(vim, ["x"]);
    expect(editor.getText()).toBe(lines);
    expect(vim.status.commandStatus).toEqual({ kind: "error", message: "E223: Recursive mapping" });
    expect(vim.status.pending).toBe(false);
    runKeys(vim, ["j"]);
    expect(head(editor)).toEqual({ row: 1, column: 0 });
  });
});

describe("a commands-only mapping after a count", () => {
  const hover: Partial<VimConfiguration> = {
    normalModeKeyBindingsNonRecursive: [{ before: ["K"], commands: ["test.hover"] }],
  };

  it("leaves the last change alone: dd 2K . repeats dd", () => {
    const { editor, vim } = setup(hover);
    runKeys(vim, ["d", "d", "2", "K", "."]);
    expect(editor.getText()).toBe("l3\nl4\nl5\nl6");
    expect(vim.status.pending).toBe(false);
  });

  it("dd 2K j . repeats dd", () => {
    const { editor, vim } = setup(hover);
    runKeys(vim, ["d", "d", "2", "K", "j", "."]);
    expect(editor.getText()).toBe("l2\nl4\nl5\nl6");
  });

  it("is left out of a macro with its count", () => {
    const { editor, vim } = setup(hover, "abcdef");
    runKeys(vim, ["q", "a", "x", "2", "K", "q"]);
    expect(vim.readRegister("a")).toBe("x");
    runKeys(vim, ["@", "a", "x"]);
    expect(editor.getText()).toBe("def");
  });

  it("does not expand a huge count when the key is parsed", () => {
    const { vim } = setup(hover);
    runKeys(vim, [..."999999999"]);
    // A host parses the key on keydown; running the plan would take the count's time.
    expect(vim.handleKey("K")).not.toBeNull();
  });

  it("keeps the count after a <Nop> mapping, as in Neovim", () => {
    const { editor, vim } = setup({ normalModeKeyBindingsNonRecursive: [{ before: ["Q"], after: ["<Nop>"] }] });
    runKeys(vim, ["2", "Q", "d", "d"]);
    expect(editor.getText()).toBe("l3\nl4\nl5\nl6");
  });
});

describe("replaying a recording", () => {
  const blackHoleDelete: Partial<VimConfiguration> = {
    normalModeKeyBindingsNonRecursive: [{ before: ["d"], after: ['"', "_", "d"] }],
  };

  it("does not remap the recorded expansion again in a macro", () => {
    const { editor, vim } = setup(blackHoleDelete, "aa bb cc dd ee ff gg hh");
    runKeys(vim, ["q", "a", "2", "d", "w", "q"]);
    expect(vim.readRegister("a")).toBe('2"_dw');
    runKeys(vim, ["@", "a"]);
    expect(editor.getText()).toBe("ee ff gg hh");
    expect(vim.status.pending).toBe(false);
  });

  it("does not remap the recorded expansion again for 3.", () => {
    const { editor, vim } = setup(blackHoleDelete, "aa bb cc dd ee ff gg hh");
    runKeys(vim, ["y", "i", "w", "d", "w", "3", "."]);
    expect(editor.getText()).toBe("ee ff gg hh");
    expect(vim.readRegister(undefined)).toBe("aa");
  });
});

describe("count around a register, without mappings", () => {
  it("multiplies a count before the register by one after it", () => {
    const { editor, vim } = setup({}, alpha);
    runKeys(vim, ["2", '"', "a", "3", "x"]);
    expect(editor.getText()).toBe(alpha.slice(6));
    expect(vim.readRegister("a")).toBe(alpha.slice(0, 6));
  });

  it("lets a count on . replace both counts", () => {
    const { editor, vim } = setup({}, alpha);
    runKeys(vim, ["2", '"', "a", "3", "x", "1", "."]);
    expect(editor.getText()).toBe(alpha.slice(7));
    expect(vim.readRegister("a")).toBe(alpha.slice(6, 7));
  });

  it('advances the numbered register when "1p is repeated with a count', () => {
    const { editor, vim } = setup({}, "l1\nl2\nl3\nl4\nl5\nl6\nl7");
    runKeys(vim, ["d", "d", "d", "d", "d", "d", '"', "1", "p", "2", ".", "."]);
    expect(editor.getText()).toBe("l4\nl3\nl2\nl1\nl1\nl2\nl5\nl6\nl7");
  });
});

// The VSCode host runs keys as plans, with an async clipboard and async native
// commands, so expansions resume after async steps.
class AsyncClipboard implements VimSystemClipboard {
  constructor(public text: string) {}
  async readText(): Promise<string> {
    await new Promise(resolve => setTimeout(resolve, 0));
    return this.text;
  }
  writeText(text: string): void {
    this.text = text;
  }
}

async function pressOnHost(vim: Vim, keys: readonly string[], clipboard: VimSystemClipboard = new AsyncClipboard("X")): Promise<void> {
  for (const key of keys) await vim.handleKey(key)?.run({ clipboard });
}

function withAsyncCommand(editor: InMemoryVimEditor, id: string): string[] {
  const log: string[] = [];
  editor.nativeCommandHandlers.set(id, async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
    log.push(id);
  });
  return log;
}

describe("on the host", () => {
  it("runs a count before a mapped key", async () => {
    const { editor, vim } = setup(xDeletesLines);
    await pressOnHost(vim, ["2", "x", "."]);
    expect(editor.getText()).toBe("l5\nl6");
  });

  it("runs a commands-only mapping count times", async () => {
    const { editor, vim } = setup({ normalModeKeyBindingsNonRecursive: [{ before: ["K"], commands: ["test.hover"] }] });
    const log = withAsyncCommand(editor, "test.hover");
    await pressOnHost(vim, ["3", "K", "j"]);
    expect(log).toEqual(["test.hover", "test.hover", "test.hover"]);
    expect(head(editor)).toEqual({ row: 1, column: 0 });
  });

  it("pastes the clipboard with a count", async () => {
    const { editor, vim } = setup({ normalModeKeyBindingsNonRecursive: [{ before: ["x"], after: ['"', "+", "p"] }] }, "abc");
    await pressOnHost(vim, ["2", "x"]);
    expect(editor.getText()).toBe("aXXbc");
  });

  it("stops with E223 after an async step, keeping the macro", async () => {
    const { editor, vim } = setup({
      normalModeKeyBindings: [{ before: ["x"], after: ["Z", "x"] }],
      normalModeKeyBindingsNonRecursive: [{ before: ["Z"], commands: ["test.step"] }],
    });
    withAsyncCommand(editor, "test.step");
    await pressOnHost(vim, ["q", "a", "j", "x", "q"]);
    expect(vim.status.commandStatus).toEqual({ kind: "error", message: "E223: Recursive mapping" });
    expect(vim.readRegister("a")).toBe("j");
  });

  it("stops with E223 after an async clipboard read, keeping the macro", async () => {
    const { vim } = setup({
      normalModeKeyBindings: [{ before: ["x"], after: ["Z", "x"] }],
      normalModeKeyBindingsNonRecursive: [{ before: ["Z"], after: ['"', "+", "P"] }],
    });
    await pressOnHost(vim, ["q", "a", "j", "x", "q"]);
    expect(vim.status.commandStatus).toEqual({ kind: "error", message: "E223: Recursive mapping" });
    expect(vim.readRegister("a")).toBe("j");
  });
});
