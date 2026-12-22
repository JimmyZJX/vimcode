// Zed reference:
// - commit: e727080af232cec481bafb2d080585091c3f5db7
// - source: crates/vim/src/normal/mark.rs and `state::MarksState`
// - translated concepts: local mark creation and mark jumps via ' / `; global
//   marks (`MarksState::global_marks`, `Mark::Path`), which Vim calls file
//   marks, that jump across documents
// - intentional differences: marks are stored as model positions, not anchors,
//   so they do not follow edits. A file mark keeps its position in the global
//   state (Zed keeps it with the buffer and serializes it per path), because a
//   closed document's model state is dropped. With an operator pending, a file
//   mark in another document aborts the operator like Vim (E20), where Zed
//   jumps. Visual marks and builtin change/jump marks remain future work.

import { VimEditorCapabilities, clipPosition } from "../editor.js";
import { Motion } from "../motion.js";
import { Position, VimSelection, rangeOfSelection, selectionHead } from "../state.js";

/** A file mark (`A`-`Z`, `:h file-marks`): the document it was set in and
    where. */
export type FileMark = { document: string; position: Position };

export class MarkState {
  private readonly marks = new Map<string, Position>();
  private previousContext: Position | undefined;

  createMark(editor: VimEditorCapabilities, key: string): void {
    this.marks.set(key, selectionHead(editor.getSelections()[0]));
  }

  setBuiltinMark(key: "." | "^", position: Position): void {
    this.marks.set(key, position);
  }

  setVisualSelectionMarks(editor: VimEditorCapabilities, selection: VimSelection): void {
    const range = rangeOfSelection(selection);
    this.marks.set("<", range.start);
    this.marks.set(">", previousPosition(editor, range.end));
  }

  position(key: string): Position | undefined {
    return this.marks.get(key);
  }

  jumpMotion(editor: VimEditorCapabilities, key: string, { line }: { line: boolean }): Motion | undefined {
    const target = this.markForJump(key);
    return target === undefined ? undefined : this.jumpTo(editor, target, { line });
  }

  jumpTo(editor: VimEditorCapabilities, target: Position, { line }: { line: boolean }): Motion {
    this.previousContext = selectionHead(editor.getSelections()[0]);
    // The mark's line may be gone: marks do not follow edits.
    return { type: "jump", position: clipPosition(editor, target), line };
  }

  private markForJump(key: string): Position | undefined {
    if (key === "`" || key === "'") return this.previousContext;
    return this.marks.get(key);
  }
}

// The marks a document's commands see: its own and the file marks, of which
// there is one per name across documents.
export class Marks {
  constructor(
    private readonly local: MarkState,
    private readonly fileMarks: Map<string, FileMark>
  ) {}

  createMark(editor: VimEditorCapabilities, key: string): void {
    const document = /^[A-Z]$/.test(key) ? editor.documentId?.() : undefined;
    if (document === undefined) this.local.createMark(editor, key);
    else this.fileMarks.set(key, { document, position: selectionHead(editor.getSelections()[0]) });
  }

  /** Undefined for an unset mark and for a file mark set in another document. */
  position(editor: VimEditorCapabilities, key: string): Position | undefined {
    const fileMark = this.fileMark(editor, key);
    if (fileMark === undefined) return this.local.position(key);
    return fileMark.here ? fileMark.position : undefined;
  }

  jumpMotion(editor: VimEditorCapabilities, key: string, options: { line: boolean }): Motion | undefined {
    const fileMark = this.fileMark(editor, key);
    if (fileMark === undefined) return this.local.jumpMotion(editor, key, options);
    return fileMark.here ? this.local.jumpTo(editor, fileMark.position, options) : undefined;
  }

  fileMarkInAnotherDocument(editor: VimEditorCapabilities, key: string): FileMark | undefined {
    const fileMark = this.fileMark(editor, key);
    return fileMark === undefined || fileMark.here ? undefined : fileMark;
  }

  // A document without a name has no file marks: `A`-`Z` are its own.
  private fileMark(editor: VimEditorCapabilities, key: string): (FileMark & { here: boolean }) | undefined {
    const document = editor.documentId?.();
    const fileMark = document === undefined ? undefined : this.fileMarks.get(key);
    return fileMark && { ...fileMark, here: fileMark.document === document };
  }
}

function previousPosition(editor: VimEditorCapabilities, position: Position): Position {
  if (position.column > 0) return { row: position.row, column: position.column - 1 };
  if (position.row > 0) return { row: position.row - 1, column: Math.max(0, editor.lineLength(position.row - 1) - 1) };
  return position;
}
