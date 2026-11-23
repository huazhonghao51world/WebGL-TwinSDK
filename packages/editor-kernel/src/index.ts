import { parseScene, type SceneDocument, TwinError } from '@twin/contracts';

interface Command { label: string; before: SceneDocument; after: SceneDocument }

export class SceneEditor {
  private document: SceneDocument;
  private past: Command[] = [];
  private future: Command[] = [];
  private saved = '';

  constructor(document: SceneDocument) {
    this.document = parseScene(document);
    this.markSaved();
  }
  get snapshot(): SceneDocument { return structuredClone(this.document); }
  get canUndo(): boolean { return this.past.length > 0; }
  get canRedo(): boolean { return this.future.length > 0; }
  get dirty(): boolean { return JSON.stringify(this.document) !== this.saved; }
  get history(): string[] { return this.past.map(command => command.label); }
  markSaved(snapshot: SceneDocument = this.document): void { this.saved = JSON.stringify(parseScene(snapshot)); }

  execute(label: string, change: (draft: SceneDocument) => void): SceneDocument {
    if (!label.trim()) throw new TwinError('E_INVALID_ARGUMENT', 'An editor command requires a label');
    const before = this.snapshot;
    const draft = this.snapshot;
    change(draft);
    const after = parseScene(draft);
    if (JSON.stringify(before) === JSON.stringify(after)) return before;
    this.past.push({ label, before, after: structuredClone(after) });
    if (this.past.length > 100) this.past.shift();
    this.future = [];
    this.document = after;
    return this.snapshot;
  }
  undo(): SceneDocument {
    const command = this.past.pop();
    if (!command) throw new TwinError('E_INVALID_ARGUMENT', 'Nothing to undo');
    this.future.push(command);
    this.document = structuredClone(command.before);
    return this.snapshot;
  }
  redo(): SceneDocument {
    const command = this.future.pop();
    if (!command) throw new TwinError('E_INVALID_ARGUMENT', 'Nothing to redo');
    this.past.push(command);
    this.document = structuredClone(command.after);
    return this.snapshot;
  }
}
