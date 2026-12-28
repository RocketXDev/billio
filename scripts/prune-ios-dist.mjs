// Runs after the iPhone build (npm run ios:sync), before Capacitor copies dist/
// into the app: leaves out website-only files so the App Store download stays
// small. The website deploy (npm run build on Vercel) never runs this.
//   media/        tutorial videos: the app streams them from the website
//                 (tutorialFile in src/content/tutorials.ts)
//   original/     source images nothing in the app references
//   screenshots/  landing-page images (the app never shows the landing page)
//   android/ ios/ the website's home-screen install icons
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

for (const folder of ["media", "original", "screenshots", "android", "ios", "download", "email"]) {
  const path = join("dist", folder);
  if (existsSync(path)) rmSync(path, { recursive: true });
}
console.log("Left website-only files out of the iPhone build.");
