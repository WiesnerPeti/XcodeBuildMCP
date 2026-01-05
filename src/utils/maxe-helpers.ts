/**
 * MAXe Helper Functions
 *
 * This utility module provides functions to work with the bundled MAXe tool.
 * MAXe is the macOS counterpart to AXe for UI automation of Mac Catalyst apps
 * and iOS/iPadOS apps running on Apple Silicon Macs.
 */

import { existsSync } from 'fs';
import { dirname, join } from 'path';
import { createTextResponse } from './validation.ts';
import { ToolResponse } from '../types/common.ts';
import type { CommandExecutor } from './execution/index.ts';
import { getDefaultCommandExecutor } from './execution/index.ts';

function getPackageRoot(): string {
  const entry = process.argv[1];
  if (entry) {
    const entryDir = dirname(entry);
    return dirname(entryDir);
  }
  return process.cwd();
}

// In the npm package, build/index.js is at the same level as bundled/
// So we go up one level from build/ to get to the package root
const bundledMaxePath = join(getPackageRoot(), 'bundled', 'maxe');

/**
 * Get the path to the bundled maxe binary
 */
export function getMaxePath(): string | null {
  // Always use bundled version for consistency
  if (existsSync(bundledMaxePath)) {
    return bundledMaxePath;
  }
  return null;
}

/**
 * Get environment variables needed for bundled MAXe to run
 */
export function getBundledMaxeEnvironment(): Record<string, string> {
  // No special environment variables needed for maxe
  return {};
}

/**
 * Check if bundled maxe tool is available
 */
export function areMaxeToolsAvailable(): boolean {
  return getMaxePath() !== null;
}

export function createMaxeNotAvailableResponse(): ToolResponse {
  return createTextResponse(
    'Bundled maxe tool not found. macOS UI automation features are not available.\n\n' +
      'This is likely an installation issue with the npm package.\n' +
      'Please reinstall xcodebuildmcp or report this issue.',
    true,
  );
}

/**
 * Compare two semver strings a and b.
 * Returns 1 if a > b, -1 if a < b, 0 if equal.
 */
function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10));
  const pb = b.split('.').map((n) => parseInt(n, 10));
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = Number.isFinite(pa[i]) ? pa[i] : 0;
    const db = Number.isFinite(pb[i]) ? pb[i] : 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

/**
 * Determine whether the bundled MAXe meets a minimum version requirement.
 * Runs `maxe --version` and parses a semantic version (e.g., "0.1.0").
 * If MAXe is missing or the version cannot be parsed, returns false.
 */
export async function isMaxeAtLeastVersion(
  required: string,
  executor?: CommandExecutor,
): Promise<boolean> {
  const maxePath = getMaxePath();
  if (!maxePath) return false;

  const exec = executor ?? getDefaultCommandExecutor();
  try {
    const res = await exec([maxePath, '--version'], 'MAXe Version', true);
    if (!res.success) return false;

    const output = res.output ?? '';
    const versionMatch = output.match(/(\d+\.\d+\.\d+)/);
    if (!versionMatch) return false;

    const current = versionMatch[1];
    return compareSemver(current, required) >= 0;
  } catch {
    return false;
  }
}
