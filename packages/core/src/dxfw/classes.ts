/**
 * CLASSES entries for the record types AutoCAD does not know from birth: it reads such a record only when the file says
 * which object class it stands for. Each is written when the file holds a record of that type.
 * [type, C++ class, application, proxy flags, is an entity]
 */
const CLASSES: readonly (readonly [string, string, string, number, 0 | 1])[] = [
  ["MULTILEADER", "AcDbMLeader", "ACDB_MLEADER_CLASS", 3071, 1],
  ["MLEADERSTYLE", "AcDbMLeaderStyle", "ACDB_MLEADERSTYLE_CLASS", 4095, 0],
  ["SORTENTSTABLE", "AcDbSortentsTable", "ObjectDBX Classes", 0, 0],
];

/** `taken`: types whose CLASS came along from an imported file. */
export function usedClassesText(texts: readonly string[], taken: ReadonlySet<string>): string {
  return CLASSES.filter(([type]) => !taken.has(type))
    .map(([type, cpp, app, flags, entity]) => {
      const count = texts.reduce((n, t) => n + t.split(`\n0\n${type}\n5\n`).length - 1 + (t.startsWith(`0\n${type}\n5\n`) ? 1 : 0), 0);
      return count > 0 ? `0\nCLASS\n1\n${type}\n2\n${cpp}\n3\n${app}\n90\n${flags}\n91\n${count}\n280\n0\n281\n${entity}\n` : "";
    })
    .join("");
}
