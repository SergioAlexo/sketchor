import { standardEncodingName } from "./cff";

/** PostScript glyph names of Latin-1 codes 161..255. */
const LATIN1 =
  ("exclamdown cent sterling currency yen brokenbar section dieresis copyright ordfeminine guillemotleft logicalnot hyphen registered macron degree plusminus twosuperior threesuperior acute mu paragraph periodcentered cedilla onesuperior ordmasculine guillemotright onequarter onehalf threequarters questiondown " +
    "Agrave Aacute Acircumflex Atilde Adieresis Aring AE Ccedilla Egrave Eacute Ecircumflex Edieresis Igrave Iacute Icircumflex Idieresis Eth Ntilde Ograve Oacute Ocircumflex Otilde Odieresis multiply Oslash Ugrave Uacute Ucircumflex Udieresis Yacute Thorn germandbls " +
    "agrave aacute acircumflex atilde adieresis aring ae ccedilla egrave eacute ecircumflex edieresis igrave iacute icircumflex idieresis eth ntilde ograve oacute ocircumflex otilde odieresis divide oslash ugrave uacute ucircumflex udieresis yacute thorn ydieresis").split(" ");

const latin1Codes = new Map(LATIN1.map((n, i) => [n, 161 + i] as const));
latin1Codes.delete("hyphen"); // 173, the soft one

/** The Latin-1 character with this glyph name ("eacute" -> "é"), or undefined. */
export function latin1Char(name: string): string | undefined {
  const c = latin1Codes.get(name);
  return c === undefined ? undefined : String.fromCharCode(c);
}

const ISO_LOW: Record<number, string> = { 45: "minus", 144: "dotlessi", 145: "grave", 146: "acute", 147: "circumflex", 148: "tilde", 149: "macron", 150: "breve", 151: "dotaccent", 152: "dieresis", 154: "ring", 155: "cedilla", 157: "hungarumlaut", 158: "ogonek", 159: "caron", 160: "space" };

/** PostScript's `ISOLatin1Encoding`. */
export function isoLatin1Name(code: number): string {
  if (code > 160) return LATIN1[code - 161] ?? "";
  return ISO_LOW[code] ?? (code < 127 ? standardEncodingName(code) : "");
}

const WIN: Record<number, string> = { 39: "quotesingle", 96: "grave", 128: "Euro", 130: "quotesinglbase", 131: "florin", 132: "quotedblbase", 133: "ellipsis", 134: "dagger", 135: "daggerdbl", 136: "circumflex", 137: "perthousand", 138: "Scaron", 139: "guilsinglleft", 140: "OE", 142: "Zcaron", 145: "quoteleft", 146: "quoteright", 147: "quotedblleft", 148: "quotedblright", 149: "bullet", 150: "endash", 151: "emdash", 152: "tilde", 153: "trademark", 154: "scaron", 155: "guilsinglright", 156: "oe", 158: "zcaron", 159: "Ydieresis", 160: "space" };

/** PDF's `WinAnsiEncoding`. */
export function winAnsiName(code: number): string {
  return WIN[code] ?? (code > 160 ? (LATIN1[code - 161] ?? "") : code < 127 ? standardEncodingName(code) : "");
}
