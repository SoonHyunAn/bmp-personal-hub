import assert from "node:assert/strict";
import { regPath, startupRemoveScript, startupRestoreScript } from "./pcstartup.js";

assert.deepEqual(regPath("HKU\\S-1-5-21-1\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run"), { path: "Registry::HKEY_USERS\\S-1-5-21-1\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run", admin: false });
assert.equal(regPath("HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run")!.admin, true);
assert.equal(regPath("Startup"), null);
const r = startupRemoveScript({ name: "it's", cmd: "x.exe", where: "HKU\\S\\Run" }, "C:\\b")!;
assert.ok(r.script.includes("-Name 'it''s'") && !r.admin);
const f = startupRemoveScript({ name: "OneNote", cmd: "OneNote.lnk", where: "Startup" }, "C:\\b")!;
assert.ok(f.script.includes("'OneNote.lnk'") && f.file?.endsWith("-OneNote.lnk") && !f.admin);
assert.equal(startupRemoveScript({ name: "a", cmd: "b", where: "Common Startup" }, "C:\\b")!.admin, true);
assert.equal(startupRemoveScript({ name: "a", cmd: "b", where: "어딘가" }, "C:\\b"), null);
assert.ok(startupRestoreScript({ name: "a", cmd: "\"C:\\a b.exe\" -m", where: "HKU\\S\\Run" })!.script.includes("-Value '\"C:\\a b.exe\" -m'"));
assert.equal(startupRestoreScript({ name: "a", cmd: "a.lnk", where: "Startup" }), null);
console.log("pcstartup.check OK");
