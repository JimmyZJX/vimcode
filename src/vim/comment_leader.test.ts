// The Neovim-recorded test_join_comment_leaders fixture pins `J` against
// `set comments=:#`. These tests cover what has no Neovim counterpart: the
// leader comes from the host language's line comment.
import { InMemoryVimEditor } from "./editor.js";
import { Vim, runKeys } from "./vim.js";

describe("comment leaders from the host language", () => {
  it("J drops the language's line comment and no other leader", () => {
    const editor = new InMemoryVimEditor("-- one\n--- two\n# three\n# four");
    editor.configureLineCommentTokenForTest("--");
    const vim = new Vim(editor);
    runKeys(vim, ["J", "j", "J"]);
    expect(editor.getText()).toBe("-- one two\n# three # four");
  });

  it("J keeps leading operators in a language without a line comment", () => {
    const editor = new InMemoryVimEditor("  >>= f\n  >>= g");
    const vim = new Vim(editor);
    runKeys(vim, ["J"]);
    expect(editor.getText()).toBe("  >>= f >>= g");
  });

  it("J keeps the leader after a line whose only leader is inside a word", () => {
    const editor = new InMemoryVimEditor('url = "http://x"\n// note');
    editor.configureLineCommentTokenForTest("//");
    const vim = new Vim(editor);
    runKeys(vim, ["J"]);
    expect(editor.getText()).toBe('url = "http://x" // note');
  });

  it(":join joins as J does", () => {
    const editor = new InMemoryVimEditor("  # a\n  # b\n  # c");
    editor.configureLineCommentTokenForTest("#");
    const vim = new Vim(editor);
    runKeys(vim, [":", "1", ",", "3", "j", "enter"]);
    expect(editor.getText()).toBe("  # a b c");
  });

  it("gq repeats the language's line comment", () => {
    const editor = new InMemoryVimEditor("-- aaa bbb ccc ddd");
    editor.configureLineCommentTokenForTest("--");
    const vim = new Vim(editor, { textwidth: 12 });
    runKeys(vim, ["g", "q", "q"]);
    expect(editor.getText()).toBe("-- aaa bbb\n-- ccc ddd");
  });

  it("gq keeps `#!` and `##` lines out of `#` comments, as Vim's `b:#` does", () => {
    const editor = new InMemoryVimEditor("#!/bin/sh\n# aaa bbb ccc ddd eee fff\n\n## ggg hhh iii jjj");
    editor.configureLineCommentTokenForTest("#");
    const vim = new Vim(editor, { textwidth: 16 });
    runKeys(vim, ["g", "q", "G"]);
    expect(editor.getText()).toBe("#!/bin/sh\n# aaa bbb ccc\n# ddd eee fff\n\n## ggg hhh iii\njjj");
  });
});
