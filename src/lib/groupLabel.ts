// How a group class is named in a dropdown (Add lesson → Make Group → Group
// Class): its title if it has one, then the first two students, each cut to
// fit, and "…" when there are more ("Teen Squad · Noah Diaz, Zoe Diaz…").

const MAX_NAME = 14;

function shorten(name: string) {
  const clean = name.trim();
  return clean.length > MAX_NAME ? `${clean.slice(0, MAX_NAME - 1).trimEnd()}…` : clean;
}

type GroupLike = {
  title?: string | null;
  group_lesson_students?: { students?: { student_name?: string | null } | null }[] | null;
};

export function groupClassLabel(group: GroupLike, fallback = "Group lesson") {
  const names = (group.group_lesson_students ?? [])
    .map((member) => member.students?.student_name?.trim())
    .filter((name): name is string => !!name);
  const people = names.length
    ? `${names.slice(0, 2).map(shorten).join(", ")}${names.length > 2 ? "…" : ""}`
    : "";
  const title = group.title?.trim() ? shorten(group.title) : "";
  if (title && people) return `${title} · ${people}`;
  return title || people || fallback;
}
