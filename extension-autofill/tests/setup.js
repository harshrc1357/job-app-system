// jsdom does not implement DataTransfer (see jsdom/jsdom#1272), and its
// HTMLInputElement.files setter validates against a real (webidl-branded)
// FileList that can only normally come from a DataTransfer. This is a
// well-known jsdom gap — the standard workaround is a test-environment-only
// polyfill, which is what this file is. Extension source code is untouched.

class FakeDataTransferItemList {
  constructor(files) {
    this._files = files;
  }
  add(file) {
    this._files.push(file);
  }
}

class FakeDataTransfer {
  constructor() {
    this._files = [];
    this.items = new FakeDataTransferItemList(this._files);
  }
  get files() {
    const arr = this._files.slice();
    arr.item = (i) => arr[i] || null;
    return arr;
  }
}

globalThis.DataTransfer = FakeDataTransfer;

Object.defineProperty(globalThis.HTMLInputElement.prototype, "files", {
  configurable: true,
  get() {
    return this.__testFiles || Object.assign([], { item: () => null });
  },
  set(value) {
    this.__testFiles = value;
  },
});
