import assert from "node:assert/strict";
import { buildScript, uninstallCmd } from "./pcclean.js";

assert.deepEqual(uninstallCmd({ name: "a", uninstall: "MsiExec.exe /I{12AB-34CD}" }), { cmd: "msiexec.exe /X{12AB-34CD} /qn /norestart", silent: true });
assert.deepEqual(uninstallCmd({ name: "a", uninstall: "x", quiet: '"C:\\a\\u.exe" /S' }), { cmd: '"C:\\a\\u.exe" /S', silent: true });
assert.deepEqual(uninstallCmd({ name: "a", uninstall: '"C:\\Program Files\\AhnLab\\V3Medic.exe" -Uninstall' }), { cmd: '"C:\\Program Files\\AhnLab\\V3Medic.exe" -Uninstall', silent: false });
assert.equal(uninstallCmd({ name: "a", uninstall: null }), null);
assert.equal(uninstallCmd({ name: "a", uninstall: "C:\\Program Files\\AhnLab\\Safe Transaction\\V3Medic.exe -Uninstall" })?.cmd, '"C:\\Program Files\\AhnLab\\Safe Transaction\\V3Medic.exe" -Uninstall');
assert.equal(uninstallCmd({ name: "a", uninstall: "C:\\x\\u.exe /S" })?.cmd, "C:\\x\\u.exe /S");
const s = buildScript([{ name: "it's", uninstall: '"C:\\x y\\u.exe" -U' }, { name: "none", uninstall: null }]);
assert.match(s, /'제거: it''s'/);
assert.match(s, /-ArgumentList '\/d \/s \/c ""C:\\x y\\u.exe" -U"'/);
assert.ok(!s.includes("none"));
console.log("pcclean.check OK");
