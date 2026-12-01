import { NextRequest, NextResponse } from "next/server";
import { getTodayDate, readLog, writeLog, updateLog, isValidDate, LogConflictError } from "@/lib/files";

export async function GET(request: NextRequest) {
  const date = request.nextUrl.searchParams.get("date") || getTodayDate();
  if (!isValidDate(date)) {
    return NextResponse.json({ error: "Invalid date format" }, { status: 400 });
  }
  const content = await readLog(date);
  console.log("[log] GET", date, "—", content.length, "chars");
  return NextResponse.json({ content, date });
}

export async function PUT(request: NextRequest) {
  const { date, content, baseContent } = await request.json();
  if (typeof date !== "string" || !isValidDate(date)) {
    return NextResponse.json({ error: "Invalid date format" }, { status: 400 });
  }
  if (typeof content !== "string" || typeof baseContent !== "string") {
    return NextResponse.json({ error: "content and baseContent must be strings" }, { status: 400 });
  }
  console.log("[log] PUT", date, "—", content.length, "chars");
  try {
    await writeLog(date, content, baseContent);
    return NextResponse.json({ success: true, content });
  } catch (error) {
    if (error instanceof LogConflictError) {
      return NextResponse.json({ error: error.message, content: error.content }, { status: 409 });
    }
    console.error("[log] Save failed", error);
    return NextResponse.json({ error: "Failed to save log" }, { status: 500 });
  }
}

/** Append a link without reading/replacing the editor's entire document. No Git operations. */
export async function POST(request: NextRequest) {
  const { date, title, url } = await request.json();
  if (typeof date !== "string" || !isValidDate(date) ||
      typeof title !== "string" || !title.trim() || typeof url !== "string") {
    return NextResponse.json({ error: "A valid date, title and HTTP(S) URL are required" }, { status: 400 });
  }
  let href: string;
  try {
    const parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("Invalid protocol");
    href = parsed.href.replace(/\(/g, "%28").replace(/\)/g, "%29");
  } catch {
    return NextResponse.json({ error: "Invalid HTTP(S) URL" }, { status: 400 });
  }
  const label = title.trim().replace(/\s+/g, " ").replace(/[\\[\]*_`<>]/g, "\\$&");
  try {
    let added = false;
    const content = await updateLog(date, (current) => {
      // Match the complete URL, not a prefix of a different recap URL.
      const urls = current.match(/https?:\/\/[^\s<>]+/g) ?? [];
      if (urls.some((value) => value.replace(/\)$/, "") === href)) return current;
      added = true;
      const separator = !current ? "" : current.endsWith("\n\n") ? "" : current.endsWith("\n") ? "\n" : "\n\n";
      return `${current}${separator}- [${label}](${href})\n`;
    });
    return NextResponse.json({ success: true, added, content, date });
  } catch (error) {
    console.error("[log] Append failed", error);
    return NextResponse.json({ error: "Failed to append link" }, { status: 500 });
  }
}
