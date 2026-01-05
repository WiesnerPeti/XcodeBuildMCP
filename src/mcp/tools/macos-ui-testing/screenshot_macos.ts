import * as z from 'zod';
import { readFileSync, unlinkSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { ToolResponse } from '../../../types/common.ts';
import { log } from '../../../utils/logging/index.ts';
import { createErrorResponse } from '../../../utils/responses/index.ts';
import type { CommandExecutor } from '../../../utils/execution/index.ts';
import { getDefaultCommandExecutor } from '../../../utils/execution/index.ts';
import {
  createMaxeNotAvailableResponse,
  getMaxePath,
  getBundledMaxeEnvironment,
} from '../../../utils/maxe-helpers.ts';
import { DependencyError, MaxeError, SystemError } from '../../../utils/errors.ts';
import {
  createSessionAwareTool,
  getSessionAwareToolSchemaShape,
} from '../../../utils/typed-tool-factory.ts';

export interface MaxeHelpers {
  getMaxePath: () => string | null;
  getBundledMaxeEnvironment: () => Record<string, string>;
  createMaxeNotAvailableResponse: () => ToolResponse;
}

const baseScreenshotSchema = z.object({
  bundleId: z.string().min(1, { message: 'Bundle ID must be non-empty' }),
  windowIndex: z.number().int().min(0).default(0),
});

type ScreenshotParams = z.infer<typeof baseScreenshotSchema>;

const publicSchemaObject = z.strictObject(baseScreenshotSchema.shape);

const LOG_PREFIX = '[MAXe]';

export async function screenshotLogic(
  params: ScreenshotParams,
  executor: CommandExecutor,
  maxeHelpers: MaxeHelpers = {
    getMaxePath,
    getBundledMaxeEnvironment,
    createMaxeNotAvailableResponse,
  },
): Promise<ToolResponse> {
  const toolName = 'screenshot_macos';
  const { bundleId, windowIndex } = params;

  log('info', `${LOG_PREFIX}/${toolName}: Capturing screenshot of ${bundleId}`);

  // Create temporary file for screenshot
  const tempPath = join(tmpdir(), `maxe_screenshot_${Date.now()}.png`);

  const commandArgs = [
    'screenshot',
    '--bundle-id',
    bundleId,
    '--output',
    tempPath,
    '--window-index',
    String(windowIndex),
  ];

  try {
    await executeMaxeCommand(commandArgs, bundleId, 'screenshot', executor, maxeHelpers);
    log('info', `${LOG_PREFIX}/${toolName}: Success for ${bundleId}`);

    // Read the screenshot file and encode as base64
    const imageData = readFileSync(tempPath);
    const base64Data = imageData.toString('base64');

    // Clean up temp file
    try {
      unlinkSync(tempPath);
    } catch {
      // Ignore cleanup errors
    }

    return {
      content: [
        {
          type: 'image',
          data: base64Data,
          mimeType: 'image/png',
        },
        {
          type: 'text',
          text: `Screenshot captured successfully for '${bundleId}' (window index: ${windowIndex}).`,
        },
      ],
    };
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    log('error', `${LOG_PREFIX}/${toolName}: Failed - ${errorMessage}`);

    // Clean up temp file on error
    try {
      unlinkSync(tempPath);
    } catch {
      // Ignore cleanup errors
    }

    if (error instanceof DependencyError) {
      return maxeHelpers.createMaxeNotAvailableResponse();
    } else if (error instanceof MaxeError) {
      return createErrorResponse(
        `Failed to capture screenshot of '${bundleId}': ${error.message}`,
        error.maxeOutput,
      );
    } else if (error instanceof SystemError) {
      return createErrorResponse(
        `System error executing maxe: ${error.message}`,
        error.originalError?.stack,
      );
    }
    return createErrorResponse(
      `An unexpected error occurred: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export default {
  name: 'screenshot_macos',
  description:
    'Capture a screenshot of a macOS application window. Returns the image for visual verification. Requires Screen Recording permission in System Settings.',
  schema: getSessionAwareToolSchemaShape({
    sessionAware: publicSchemaObject,
    legacy: baseScreenshotSchema,
  }),
  annotations: {
    title: 'Screenshot macOS',
    readOnlyHint: true,
  },
  handler: createSessionAwareTool<ScreenshotParams>({
    internalSchema: baseScreenshotSchema as unknown as z.ZodType<ScreenshotParams, unknown>,
    logicFunction: (params: ScreenshotParams, executor: CommandExecutor) =>
      screenshotLogic(params, executor, {
        getMaxePath,
        getBundledMaxeEnvironment,
        createMaxeNotAvailableResponse,
      }),
    getExecutor: getDefaultCommandExecutor,
    requirements: [{ allOf: ['bundleId'], message: 'bundleId is required' }],
  }),
};

async function executeMaxeCommand(
  commandArgs: string[],
  bundleId: string,
  commandName: string,
  executor: CommandExecutor = getDefaultCommandExecutor(),
  maxeHelpers: MaxeHelpers = { getMaxePath, getBundledMaxeEnvironment, createMaxeNotAvailableResponse },
): Promise<void> {
  const maxeBinary = maxeHelpers.getMaxePath();
  if (!maxeBinary) {
    throw new DependencyError('MAXe binary not found');
  }

  const fullCommand = [maxeBinary, ...commandArgs];

  try {
    const maxeEnv = maxeBinary !== 'maxe' ? maxeHelpers.getBundledMaxeEnvironment() : undefined;
    const result = await executor(fullCommand, `${LOG_PREFIX}: ${commandName}`, false, maxeEnv);

    if (!result.success) {
      throw new MaxeError(
        `maxe command '${commandName}' failed.`,
        commandName,
        result.error ?? result.output,
        bundleId,
      );
    }
  } catch (error: unknown) {
    if (error instanceof MaxeError) {
      throw error;
    }
    if (error instanceof Error) {
      throw new SystemError(`Failed to execute maxe command: ${error.message}`, error);
    }
    throw new SystemError(`Failed to execute maxe command: ${String(error)}`);
  }
}
