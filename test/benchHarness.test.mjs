import test from "node:test";
import assert from "node:assert/strict";
import {
  loadLabels,
  summarize,
  emptyMatrix,
  deterministicChecks,
  gradeFromScore,
} from "../bench/run-bench.mjs";

test("bench: labeled dataset loads and every job has an id", () => {
  const data = loadLabels();
  assert.ok(Array.isArray(data.jobs));
  assert.ok(data.jobs.length > 0, "bench/eval-labels.json should ship example rows");
  for (const job of data.jobs) {
    assert.ok(job.id, "each job needs an id");
    assert.ok(job.role || job.content, "each job needs a role or content");
  }
  assert.ok(data.thresholds.A > data.thresholds.B, "thresholds must be ordered");
});

test("bench: confusion matrix is square and zeroed", () => {
  const m = emptyMatrix();
  const grades = ["A", "B", "C", "D", "F"];
  for (const actual of grades) {
    for (const expected of grades) {
      assert.equal(m[actual][expected], 0);
    }
  }
  assert.equal(Object.keys(m).length, grades.length);
});

test("bench: summarize counts exact and adjacent matches only for labeled rows", () => {
  const stats = summarize([
    { expected: "A", actual: "A" },
    { expected: "B", actual: "C" }, // adjacent
    { expected: "B", actual: "B" },
    { expected: "F", actual: "A" }, // far
    { expected: null, actual: "A" }, // unlabeled, ignored
    { expected: "A", actual: null }, // failed run, ignored
  ]);
  assert.equal(stats.labeled, 4);
  assert.equal(stats.exact, 2);
  assert.equal(stats.adjacent, 3);
  assert.equal(stats.exactPct, 50);
});

test("bench: summarize handles an empty labeled set without dividing by zero", () => {
  const stats = summarize([{ expected: null, actual: null }]);
  assert.equal(stats.labeled, 0);
  assert.equal(stats.exactPct, null);
  assert.equal(stats.adjacentPct, null);
});

test("bench: dataset validation catches unsatisfiable and malformed labels", () => {
  const problems = deterministicChecks({
    jobs: [
      { id: "no-content", expected_grade: "A", content: "too short" },
      { id: "bad-grade", expected_grade: "Z", content: "x".repeat(200) },
      { id: "nan-years", expected_grade: null, content: "x".repeat(200), min_experience_years: "abc" },
      { id: "fine", expected_grade: "B", content: "x".repeat(200), min_experience_years: 1 },
    ],
  });
  const ids = problems.map((p) => p.id);
  assert.ok(ids.includes("no-content"));
  assert.ok(ids.includes("bad-grade"));
  assert.ok(ids.includes("nan-years"));
  assert.ok(!ids.includes("fine"));
});

test("bench: grade boundaries match the validator the pipeline uses", () => {
  assert.equal(gradeFromScore(8.0), "A");
  assert.equal(gradeFromScore(7.9), "B");
  assert.equal(gradeFromScore(6.5), "B");
  assert.equal(gradeFromScore(6.4), "C");
  assert.equal(gradeFromScore(5.0), "C");
  assert.equal(gradeFromScore(4.9), "D");
  assert.equal(gradeFromScore(3.5), "D");
  assert.equal(gradeFromScore(3.4), "F");
});
