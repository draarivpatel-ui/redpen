export const JUDGE_DEMO_SCRIPT = Object.freeze({
  id: 'guided-projectile-demo',
  caseId: 'physics-projectile-audit',
  title: 'Show me tour',
  description: 'A deterministic walkthrough that uses the real annotation and scoring path. One intentionally false mark is included so you can see precision feedback, not only perfect detection.',
  actions: Object.freeze([
    Object.freeze({
      segmentId: 'proj-03',
      type: 'unit-mismatch',
      confidence: 92,
      correction: '1.25 m is 125 cm, not 12.5 cm. Keep meters with m/s² or convert by a factor of 100 before solving.',
      note: 'This tour marks the incorrect meter to centimeter conversion.'
    }),
    Object.freeze({
      segmentId: 'proj-05',
      type: 'logical-leap',
      confidence: 88,
      correction: 'Horizontal speed does not cancel gravity. Gravity acts vertically and, with air resistance ignored, vertical fall time is independent of horizontal velocity.',
      note: 'This tour catches the invented interaction between horizontal motion and gravity.'
    }),
    Object.freeze({
      segmentId: 'proj-02',
      type: 'boundary-error',
      confidence: 50,
      correction: 'Check the displacement sign and initial height boundary before accepting this kinematic setup.',
      note: 'This tour deliberately marks a clean equation at the minimum 50 percent confidence so the false-alarm feedback is visible.'
    }),
    Object.freeze({
      segmentId: 'proj-07',
      type: 'boundary-error',
      confidence: 95,
      correction: 'At t = 0 the ball is still at the table edge, 1.25 m above the ground. It reaches the ground only when vertical displacement is -1.25 m.',
      note: 'This tour corrects the initial-condition boundary error.'
    })
  ])
});

export function createDemoAnnotation(action, index) {
  const at = new Date(Date.UTC(2026, 0, 1, 12, 0, index)).toISOString();
  return Object.freeze({
    id: `demo-${action.segmentId}`,
    caseId: JUDGE_DEMO_SCRIPT.caseId,
    segmentId: action.segmentId,
    type: action.type,
    correction: action.correction,
    confidence: action.confidence,
    at,
    source: 'demo'
  });
}

export function createDemoAnnotations() {
  return JUDGE_DEMO_SCRIPT.actions.map((action, index) => createDemoAnnotation(action, index));
}
