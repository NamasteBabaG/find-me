import { NextResponse, type NextRequest } from "next/server";
import { ga4Document, isPublicAnalyticsPage, supportsAnalyticsFrame } from "@/infra/analytics/ga4";

const uncached = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" };

export async function GET(request: NextRequest, { params }: { params: Promise<{ page: string }> }) {
  const { page } = await params;
  // Only an embedded public page can start measurement. A direct navigation,
  // an unrecognised page or any query parameter yields no tag.
  if (!isPublicAnalyticsPage(page) || request.nextUrl.search || !supportsAnalyticsFrame(request.headers)) {
    return new NextResponse(null, { status: 204, headers: uncached });
  }

  return new NextResponse(ga4Document(page), {
    headers: { ...uncached, "Content-Type": "text/html; charset=utf-8" },
  });
}
