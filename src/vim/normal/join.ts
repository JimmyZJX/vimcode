// Zed reference:
// - commit: e727080af232cec481bafb2d080585091c3f5db7
// - sources: crates/vim/src/normal.rs JoinLines / JoinLinesNoWhitespace
// - translated concepts: normal and visual line joining
// - intentional differences: this is a model-buffer implementation and only models
//   the whitespace behavior needed by current fixtures. Dropping comment leaders
//   follows Neovim's `do_join`, not Zed.

import { CommentLeader, commentLeaderEnd, commentLeaders, hasLineComment } from "../comment_leader.js";
import { VimEditorCapabilities } from "../editor.js";
import { charwiseSelection } from "../state.js";

export function joinLines(
  editor: VimEditorCapabilities,
  row: number,
  count: number,
  { insertWhitespace }: { insertWhitespace: boolean }
): void {
  const lineCount = editor.lineCount();
  if (row < 0 || row + 1 >= lineCount) return;

  const lines = editor.getText().split("\n");
  const times = Math.max(1, count);
  const startRow = Math.max(0, Math.min(row, lines.length - 1));
  let cursorColumn = editor.lineLength(startRow);
  // No default leaders here: they would eat operators that start a line, such
  // as OCaml's `>>=`, in a language that declares no line comment.
  const leaders = commentLeaders(editor, startRow);
  let previous = lines[startRow];

  let joins = 0;
  for (; joins < times && startRow + 1 < lines.length; joins++) {
    const joined = lines[startRow + 1];
    const body = hasLineComment(previous, leaders) ? withoutCommentLeader(joined, leaders) : joined;
    previous = joined;
    const current = lines[startRow].replace(/\s+$/, "");
    const next = insertWhitespace ? body.replace(/^\s+/, "") : body;
    cursorColumn = current.length;
    lines.splice(startRow, 2, `${current}${insertWhitespace && next.length > 0 ? " " : ""}${next}`);
  }
  // Nothing follows the join point when the last joined line was empty.
  cursorColumn = Math.min(cursorColumn, Math.max(0, lines[startRow].length - 1));

  const endRow = startRow + joins;
  editor.applyEdits(
    [{
      range: {
        start: { row: startRow, column: 0 },
        end: { row: endRow, column: editor.lineLength(endRow) },
      },
      text: lines[startRow],
    }],
    [charwiseSelection({ row: startRow, column: cursorColumn })]
  );
}

function withoutCommentLeader(line: string, leaders: readonly CommentLeader[]): string {
  const indent = /^[ \t]*/.exec(line)![0].length;
  const end = commentLeaderEnd(line, indent, leaders);
  return end === undefined ? line : line.slice(end);
}
