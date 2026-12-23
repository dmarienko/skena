// - the few vscode APIs the harness adapter touches, for tests run under plain node
// - one object on globalThis: the harness bundle carries its own copy of this module, the test imports another
export const testConfig = (globalThis.skenaTestConfig ??= {});
export const workspace = { getConfiguration: () => ({ get: key => testConfig[key] }), workspaceFolders: [] };
export const window = { createOutputChannel: () => ({ appendLine() {}, append() {}, show() {}, dispose() {} }) };
export default { workspace, window };
