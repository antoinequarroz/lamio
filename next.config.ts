import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Self-contained server for the Docker image.
  output: "standalone",
  serverExternalPackages: ["better-sqlite3", "imapflow", "nodemailer", "@sentry/node"],
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          // Private conversations: never inside someone else's page, never leaking its URLs.
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          // Calls happen in Lamio's own call screen: the camera, the microphone and screen sharing are
          // for Lamio's pages only, never for a frame inside them (a mail, a tool of the suite).
          { key: "Permissions-Policy", value: "camera=(self), microphone=(self), display-capture=(self), geolocation=()" },
        ],
      },
    ];
  },
};

export default nextConfig;
