// Remap expansions as they re-dispatch: what a macro records, and what an
// expansion leaves behind for the next key.
import { InMemoryVimEditor } from "./editor.js";
import type { VimSystemClipboard } from "./registers.js";
import { Vim, runKeys } from "./vim.js";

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

async function pressOnHost(vim: Vim, keys: readonly string[], clipboard: VimSystemClipboard): Promise<void> {
  for (const key of keys) await vim.handleKey(key)?.run({ clipboard });
}

const lines = "l1\nl2\nl3\nl4\nl5\nl6";

function head(editor: InMemoryVimEditor): { row: number; column: number } {
  const selection = editor.getSelections()[0] as any;
  return selection.cursor ?? selection.head;
}

describe("remap expansions", () => {
  it("record a visual-mode mapped key as its expansion only", () => {
    const editor = new InMemoryVimEditor(lines);
    const vim = new Vim(editor, { visualModeKeyBindingsNonRecursive: [{ before: ["x"], after: ["j"] }] });
    runKeys(vim, ["q", "a", "v", "x", "d", "q"]);
    expect(vim.readRegister("a")).toBe("vjd");
    expect(editor.getText()).toBe("2\nl3\nl4\nl5\nl6");
    runKeys(vim, ["@", "a"]);
    expect(editor.getText()).toBe("3\nl4\nl5\nl6");
  });

  it("apply a visual-mode mapping at once on a key that starts a built-in chord", () => {
    const editor = new InMemoryVimEditor("aa bb cc\ndd ee ff");
    const vim = new Vim(editor, { visualModeKeyBindingsNonRecursive: [{ before: ["a"], after: ["j"] }] });
    runKeys(vim, ["q", "q", "v", "a", "w", "d", "q"]);
    expect(editor.getText()).toBe("e ff");
    expect(vim.readRegister("q")).toBe("vjwd");
  });

  it("run a nested expansion before the rest of the outer rhs", () => {
    const editor = new InMemoryVimEditor("abc\ndef\nghi");
    const vim = new Vim(editor, {
      normalModeKeyBindings: [{ before: ["x"], after: ["Z", "l"] }],
      normalModeKeyBindingsNonRecursive: [{ before: ["Z"], after: ["d", "d"] }],
    });
    runKeys(vim, ["x"]);
    expect(editor.getText()).toBe("def\nghi");
    expect(head(editor)).toEqual({ row: 0, column: 1 });
    expect(vim.status.pending).toBe(false);
  });

  it("finish a nested expansion's async commands before the rest of the outer rhs", async () => {
    const editor = new InMemoryVimEditor(lines);
    const log: string[] = [];
    for (const id of ["test.one", "test.two"]) {
      editor.nativeCommandHandlers.set(id, async () => {
        await new Promise(resolve => setTimeout(resolve, 0));
        log.push(`${id}@${head(editor).row}`);
      });
    }
    const vim = new Vim(editor, {
      normalModeKeyBindings: [{ before: ["x"], after: ["Z", "j"] }],
      normalModeKeyBindingsNonRecursive: [{ before: ["Z"], commands: ["test.one", "test.two"] }],
    });
    await pressOnHost(vim, ["x"], new AsyncClipboard(""));
    expect(log).toEqual(["test.one@0", "test.two@0"]);
    expect(head(editor)).toEqual({ row: 1, column: 0 });
  });

  it("finish a nested expansion's clipboard paste before the rest of the outer rhs", async () => {
    const editor = new InMemoryVimEditor("abc\ndef");
    const vim = new Vim(editor, {
      normalModeKeyBindings: [{ before: ["x"], after: ["Z", "l"] }],
      normalModeKeyBindingsNonRecursive: [{ before: ["Z"], after: ['"', "+", "p"] }],
    });
    await pressOnHost(vim, ["x"], new AsyncClipboard("X"));
    expect(editor.getText()).toBe("aXbc\ndef");
  });

  it("do not leave a count behind when they end on an unbound key", () => {
    const editor = new InMemoryVimEditor(lines);
    const vim = new Vim(editor, { normalModeKeyBindingsNonRecursive: [{ before: ["x"], after: ["2", "Z"] }] });
    runKeys(vim, ["x", "j"]);
    expect(head(editor)).toEqual({ row: 1, column: 0 });
  });
});
