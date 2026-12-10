import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clearNote, noteKey, readNote, writeNote, type DraftStore } from "../ui/lib/note-draft.js";

const memory = (): DraftStore & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
};

describe("the note draft", () => {
  it("keeps one draft per job", () => {
    const store = memory();
    writeNote(store, "j1", "use the shared helper");
    writeNote(store, "j2", "other");
    assert.equal(readNote(store, "j1"), "use the shared helper");
    assert.equal(readNote(store, "j2"), "other");
    assert.equal(readNote(store, "j3"), "");
    assert.equal(noteKey("j1"), "kiln-note:j1");
  });

  it("drops the key when the draft is cleared or blank", () => {
    const store = memory();
    writeNote(store, "j1", "text");
    writeNote(store, "j1", "   ");
    assert.equal(store.data.size, 0);
    writeNote(store, "j1", "text");
    clearNote(store, "j1");
    assert.equal(readNote(store, "j1"), "");
  });

  it("survives a store that throws", () => {
    const broken: DraftStore = {
      getItem: () => { throw new Error("denied"); },
      setItem: () => { throw new Error("denied"); },
      removeItem: () => { throw new Error("denied"); },
    };
    assert.equal(readNote(broken, "j1"), "");
    assert.doesNotThrow(() => writeNote(broken, "j1", "x"));
  });
});
