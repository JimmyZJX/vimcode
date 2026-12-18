// Vim 'comments', restricted to single-line leaders: `J` drops the leader of a
// joined comment line ('formatoptions' `j`, a Neovim default) and `gq` repeats
// it on continuation lines.

import type { VimEditorCapabilities } from "./editor.js";

export type CommentLeader = { token: string; blankRequired: boolean };

// The host language's line comment stands in for a filetype's 'comments';
// empty when the language declares none.
export function commentLeaders(editor: VimEditorCapabilities, row: number): readonly CommentLeader[] {
  const token = editor.lineCommentToken?.(row)?.trim();
  return token ? [{ token, blankRequired: false }] : [];
}

// End offset of the comment leader that starts at [start], if any. A run of
// the token's last character belongs to the leader (`///`, `;;;`), unless a
// blank must follow the token (`##` is no `b:#` leader in Vim).
export function commentLeaderEnd(
  line: string,
  start: number,
  leaders: readonly CommentLeader[]
): number | undefined {
  for (const { token, blankRequired } of leaders) {
    if (!line.startsWith(token, start)) continue;
    let end = start + token.length;
    if (blankRequired) {
      if (end < line.length && !/[ \t]/.test(line[end])) continue;
    } else {
      while (line[end] === token[token.length - 1]) end++;
    }
    return end;
  }
  return undefined;
}

// Vim `get_last_leader_offset`: whether [line] holds a line comment. Unlike
// Vim, a leader inside the line must follow whitespace (a trailing comment),
// which keeps `http://` out without the 'b' flag that host tokens lack.
export function hasLineComment(line: string, leaders: readonly CommentLeader[]): boolean {
  for (let start = 0; start < line.length; start++) {
    if (start > 0 && !/[ \t]/.test(line[start - 1])) continue;
    if (commentLeaderEnd(line, start, leaders) !== undefined) return true;
  }
  return false;
}
