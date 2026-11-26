import { chromium, type Browser } from 'playwright';
import { firstLine } from './util/text.js';

export async function launchBrowser(headed = false): Promise<Browser> {
  try {
    return await chromium.launch({ headless: !headed });
  } catch (err) {
    throw new Error(
      `Could not start Chromium: ${firstLine(err)}. Install it once with: npx playwright install chromium`,
    );
  }
}
