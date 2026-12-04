import { NextRequest, NextResponse } from "next/server";
import { readConfig, writeConfig } from "@/lib/files";
import { normalizeSlackChannel } from "@/lib/slackChannels";

export async function GET() {
  const config = await readConfig({ strict: true });
  return NextResponse.json(config);
}

export async function PUT(request: NextRequest) {
  const body = await request.json();
  const config = await readConfig({ strict: true });

  if (Array.isArray(body.ignoredRepos)) {
    config.ignoredRepos = body.ignoredRepos
      .filter((r: unknown) => typeof r === "string")
      .map((r: string) => r.trim().slice(0, 200))
      .filter(Boolean)
      .slice(0, 100);
  }

  for (const key of ["slackChannels", "blockedSlackChannels"] as const) {
    if (body[key] === undefined) continue;
    if (!Array.isArray(body[key]) || body[key].length > 100) {
      return NextResponse.json({ error: `Invalid ${key} list` }, { status: 400 });
    }
    const channels: string[] = [];
    for (const value of body[key]) {
      if (typeof value !== "string") {
        return NextResponse.json({ error: `Invalid ${key} channel` }, { status: 400 });
      }
      const channel = normalizeSlackChannel(value);
      if (!channel || channel.length > 200) {
        return NextResponse.json({ error: `Invalid ${key} channel` }, { status: 400 });
      }
      if (!channels.includes(channel)) {
        channels.push(channel);
      }
    }
    config[key] = channels;
  }

  if (typeof body.dailyActivityAutoRun === "boolean") {
    config.dailyActivityAutoRun = body.dailyActivityAutoRun;
  }

  if (typeof body.fontSize === "string" && ["0.875", "1", "1.125", "1.25"].includes(body.fontSize)) {
    config.fontSize = body.fontSize;
  }

  await writeConfig(config);
  return NextResponse.json(config);
}
