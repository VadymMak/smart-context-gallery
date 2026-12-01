import { NextResponse } from 'next/server';

export async function POST() {
  const response = NextResponse.json({ success: true });
  response.cookies.delete('ak-gallery-session');
  // Clear legacy cookies from sessions that pre-date the signed-cookie migration
  response.cookies.delete('ak-gallery-auth');
  response.cookies.delete('ak-gallery-user');
  return response;
}
