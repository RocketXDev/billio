// How group classes are named in the Add lesson dropdown.
import { test } from "node:test";
import assert from "node:assert/strict";
import { groupClassLabel } from "../../src/lib/groupLabel.ts";

const roster = (...names: string[]) => names.map((student_name) => ({ students: { student_name } }));

test("up to two names, then … when there are more", () => {
  assert.equal(groupClassLabel({ group_lesson_students: roster("Ava Parker") }), "Ava Parker");
  assert.equal(groupClassLabel({ group_lesson_students: roster("Noah Diaz", "Zoe Diaz") }), "Noah Diaz, Zoe Diaz");
  assert.equal(groupClassLabel({ group_lesson_students: roster("Noah Diaz", "Zoe Diaz", "Mia Chen") }), "Noah Diaz, Zoe Diaz…");
});

test("long names are cut to fit", () => {
  assert.equal(
    groupClassLabel({ group_lesson_students: roster("Alexandria Montgomery-Smith", "Bo Li") }),
    "Alexandria Mo…, Bo Li",
  );
});

test("a title comes first; no students and no title falls back", () => {
  assert.equal(groupClassLabel({ title: "Teen Squad", group_lesson_students: roster("Noah Diaz", "Zoe Diaz", "Mia Chen") }), "Teen Squad · Noah Diaz, Zoe Diaz…");
  assert.equal(groupClassLabel({ title: "Teen Squad", group_lesson_students: [] }), "Teen Squad");
  assert.equal(groupClassLabel({ title: "  ", group_lesson_students: null }, "Group Lesson"), "Group Lesson");
});
