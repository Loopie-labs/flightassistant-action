// Checks what the fleet action's two issue syncs left in the mock GitHub API (see mock-server.mjs).
import assert from "node:assert/strict";

const { issues } = await (await fetch("http://127.0.0.1:8787/__issues")).json();
console.log(JSON.stringify(issues, null, 2));
const [bravo, charlie, delta, stranger, ...created] = issues;

assert.equal(created.length, 1, "only X500-Alpha needs a new issue, once");
assert.equal(created[0].title, "[FlightAssistant] Fleet drift (ALERT): X500-Alpha");
assert.match(created[0].body, /Motor 2 is working harder than before/);
assert.deepEqual(created[0].labels, ["fleet-drift"]);
assert.ok(!issues.some((i) => i.body.includes("[object Object]")));

// The second run asked for min-level alert, which must not close a vehicle at watch.
assert.equal(bravo.state, "open");
assert.equal(bravo.title, "[FlightAssistant] Fleet drift (WATCH): X500-Bravo");
assert.equal(charlie.state, "closed");
assert.equal(charlie.comments.length, 1);
assert.equal(delta.state, "open");
assert.equal(delta.comments.length, 0);
assert.equal(stranger.state, "open");
assert.equal(stranger.title, "Seeded veh-x500-01");
assert.equal(stranger.comments.length, 0);
console.log("Fleet issue sync: as expected.");
