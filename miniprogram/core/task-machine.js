/**
 * Small deterministic state machine for the single active image task.
 * Terminal operations (cancel/abandon/saved/expired) return `null` state and
 * let the caller perform file cleanup and summary creation.
 */

var STATES = {
  DETECTING: "detecting",
  REVIEW: "review",
  PROCESSING: "processing",
  READY: "ready",
  FAILED: "failed",
  INTERRUPTED: "interrupted"
};

function reject() {
  return { ok: false, errorCode: "INVALID_OPERATION" };
}

function transition(state, event, context) {
  var ctx = context || {};
  switch (event) {
    case "detection_done":
      return state === STATES.DETECTING ? { ok: true, state: STATES.REVIEW } : reject();
    case "confirmation":
      if (state !== STATES.REVIEW) return reject();
      return ctx.hasMask ? { ok: true, state: STATES.PROCESSING } : { ok: false, errorCode: "NO_CONFIRMED_REGION" };
    case "repair_done":
      return state === STATES.PROCESSING ? { ok: true, state: STATES.READY } : reject();
    case "undo_result":
      return state === STATES.READY ? { ok: true, state: STATES.REVIEW } : reject();
    case "fail":
      if (state !== STATES.DETECTING && state !== STATES.PROCESSING) return reject();
      return { ok: true, state: STATES.FAILED, errorStage: state === STATES.DETECTING ? "detection" : "repair" };
    case "interrupt":
      if (state !== STATES.DETECTING && state !== STATES.PROCESSING) return reject();
      return { ok: true, state: STATES.INTERRUPTED, errorStage: state === STATES.DETECTING ? "detection" : "repair" };
    case "retry":
      if (state !== STATES.FAILED && state !== STATES.INTERRUPTED) return reject();
      if (ctx.errorStage === "detection") return { ok: true, state: STATES.DETECTING };
      if (ctx.errorStage === "repair") return { ok: true, state: STATES.PROCESSING };
      return reject();
    case "return_to_review":
      if (state !== STATES.FAILED && state !== STATES.INTERRUPTED) return reject();
      return ctx.errorStage === "repair" ? { ok: true, state: STATES.REVIEW } : reject();
    case "saved":
      return state === STATES.READY ? { ok: true, state: null } : reject();
    case "cancel":
    case "abandon":
    case "expire":
      return { ok: true, state: null };
    default:
      return reject();
  }
}

module.exports = {
  STATES: STATES,
  transition: transition
};
