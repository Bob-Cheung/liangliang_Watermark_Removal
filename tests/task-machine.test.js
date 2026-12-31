const test = require("node:test");
const assert = require("node:assert/strict");
const { STATES, transition } = require("../miniprogram/core/task-machine");

test("the normal path reaches ready and saved only after confirmation and a valid result", () => {
  assert.equal(transition(STATES.DETECTING, "detection_done").state, STATES.REVIEW);
  const confirmed = transition(STATES.REVIEW, "confirmation", { hasMask: true });
  assert.equal(confirmed.state, STATES.PROCESSING);
  assert.equal(transition(STATES.PROCESSING, "repair_done").state, STATES.READY);
  const saved = transition(STATES.READY, "saved");
  assert.equal(saved.ok, true);
  assert.equal(saved.state, null);
});

test("confirmation is refused before a mask exists or in any other state", () => {
  assert.equal(transition(STATES.REVIEW, "confirmation", { hasMask: false }).errorCode, "NO_CONFIRMED_REGION");
  assert.equal(transition(STATES.DETECTING, "confirmation", { hasMask: true }).ok, false);
  assert.equal(transition(STATES.PROCESSING, "confirmation", { hasMask: true }).ok, false);
  assert.equal(transition(STATES.READY, "confirmation", { hasMask: true }).ok, false);
});

test("a detection or repair failure can retry only its own stage", () => {
  let out = transition(STATES.DETECTING, "fail");
  assert.equal(out.state, STATES.FAILED);
  assert.equal(out.errorStage, "detection");
  assert.equal(transition(out.state, "retry", { errorStage: out.errorStage }).state, STATES.DETECTING);
  out = transition(STATES.PROCESSING, "fail");
  assert.equal(out.state, STATES.FAILED);
  assert.equal(out.errorStage, "repair");
  assert.equal(transition(out.state, "retry", { errorStage: out.errorStage }).state, STATES.PROCESSING);
  assert.equal(transition(STATES.FAILED, "retry", { errorStage: "other" }).ok, false);
});

test("interrupt and repair failure can return to mask review only for repair stage", () => {
  const stop = transition(STATES.PROCESSING, "interrupt");
  assert.equal(stop.state, STATES.INTERRUPTED);
  assert.equal(stop.errorStage, "repair");
  assert.equal(transition(stop.state, "return_to_review", { errorStage: stop.errorStage }).state, STATES.REVIEW);
  assert.equal(transition(STATES.FAILED, "return_to_review", { errorStage: "detection" }).ok, false);
  assert.equal(transition(STATES.REVIEW, "return_to_review", { errorStage: "repair" }).ok, false);
});

test("saved and undo result cannot bypass a valid ready state", () => {
  assert.equal(transition(STATES.PROCESSING, "saved").ok, false);
  assert.equal(transition(STATES.REVIEW, "saved").ok, false);
  assert.equal(transition(STATES.READY, "undo_result").state, STATES.REVIEW);
  assert.equal(transition(STATES.REVIEW, "undo_result").ok, false);
});

test("terminal actions are available for every active state and no state changes after saved", () => {
  for (const state of Object.values(STATES)) {
    assert.equal(transition(state, "cancel").ok, true, state);
    assert.equal(transition(state, "abandon").ok, true, state);
    assert.equal(transition(state, "expire").ok, true, state);
  }
  assert.equal(transition(null, "detection_done").ok, false);
  assert.equal(transition("unknown", "repair_done").ok, false);
});

test("the same completion event cannot repeat a result", () => {
  assert.equal(transition(STATES.READY, "repair_done").ok, false);
  assert.equal(transition(STATES.REVIEW, "detection_done").ok, false);
});
