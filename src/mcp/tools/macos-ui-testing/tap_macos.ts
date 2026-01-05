import * as z from 'zod';
import type { ToolResponse } from '../../../types/common.ts';
import { log } from '../../../utils/logging/index.ts';
import { createTextResponse, createErrorResponse } from '../../../utils/responses/index.ts';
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
import { describeUITimestamps } from './describe_macos_ui.ts';

export interface MaxeHelpers {
  getMaxePath: () => string | null;
  getBundledMaxeEnvironment: () => Record<string, string>;
  createMaxeNotAvailableResponse: () => ToolResponse;
}

// Define schema
const baseTapSchema = z.object({
  bundleId: z.string().min(1, { message: 'Bundle ID must be non-empty' }),
  x: z.number({ message: 'X coordinate is required' }),
  y: z.number({ message: 'Y coordinate is required' }),
  windowIndex: z.number().int().min(0).default(0),
  double: z.boolean().default(false),
  right: z.boolean().default(false),
});

type TapParams = z.infer<typeof baseTapSchema>;

const publicSchemaObject = z.strictObject(baseTapSchema.shape);

const LOG_PREFIX = '[MAXe]';
const DESCRIBE_UI_WARNING_TIMEOUT = 60000; // 60 seconds

function getCoordinateWarning(bundleId: string): string | null {
  const session = describeUITimestamps.get(bundleId);
  if (!session) {
    return 'Warning: describe_macos_ui has not been called yet. Consider using describe_macos_ui for precise coordinates instead of guessing from screenshots.';
  }

  const timeSinceDescribe = Date.now() - session.timestamp;
  if (timeSinceDescribe > DESCRIBE_UI_WARNING_TIMEOUT) {
    const secondsAgo = Math.round(timeSinceDescribe / 1000);
    return `Warning: describe_macos_ui was last called ${secondsAgo} seconds ago. Consider refreshing UI coordinates with describe_macos_ui instead of using potentially stale coordinates.`;
  }

  return null;
}

export async function tapLogic(
  params: TapParams,
  executor: CommandExecutor,
  maxeHelpers: MaxeHelpers = {
    getMaxePath,
    getBundledMaxeEnvironment,
    createMaxeNotAvailableResponse,
  },
): Promise<ToolResponse> {
  const toolName = 'tap_macos';
  const { bundleId, x, y, windowIndex, double: doubleClick, right: rightClick } = params;

  const clickType = rightClick ? 'Right-click' : doubleClick ? 'Double-click' : 'Tap';
  const targetDescription = `(${x}, ${y})`;
  const actionDescription = `${clickType} at ${targetDescription}`;

  log('info', `${LOG_PREFIX}/${toolName}: ${actionDescription} on ${bundleId}`);

  const commandArgs = [
    'tap',
    '--bundle-id',
    bundleId,
    '-x',
    String(x),
    '-y',
    String(y),
    '--window-index',
    String(windowIndex),
  ];

  if (doubleClick) {
    commandArgs.push('--double');
  }
  if (rightClick) {
    commandArgs.push('--right');
  }

  try {
    await executeMaxeCommand(commandArgs, bundleId, 'tap', executor, maxeHelpers);
    log('info', `${LOG_PREFIX}/${toolName}: Success for ${bundleId}`);

    const warning = getCoordinateWarning(bundleId);
    const message = `${actionDescription} simulated successfully on '${bundleId}'.`;

    if (warning) {
      return createTextResponse(`${message}\n\n${warning}`);
    }

    return createTextResponse(message);
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    log('error', `${LOG_PREFIX}/${toolName}: Failed - ${errorMessage}`);

    if (error instanceof DependencyError) {
      return maxeHelpers.createMaxeNotAvailableResponse();
    } else if (error instanceof MaxeError) {
      return createErrorResponse(
        `Failed to simulate ${actionDescription.toLowerCase()} on '${bundleId}': ${error.message}`,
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
  name: 'tap_macos',
  description:
    "Tap/click at specific coordinates in a macOS application window. Use describe_macos_ui first to get precise element coordinates (don't guess from screenshots). Coordinates are window-relative points.",
  schema: getSessionAwareToolSchemaShape({
    sessionAware: publicSchemaObject,
    legacy: baseTapSchema,
  }),
  annotations: {
    title: 'Tap macOS',
    destructiveHint: true,
  },
  handler: createSessionAwareTool<TapParams>({
    internalSchema: baseTapSchema as unknown as z.ZodType<TapParams, unknown>,
    logicFunction: (params: TapParams, executor: CommandExecutor) =>
      tapLogic(params, executor, {
        getMaxePath,
        getBundledMaxeEnvironment,
        createMaxeNotAvailableResponse,
      }),
    getExecutor: getDefaultCommandExecutor,
    requirements: [{ allOf: ['bundleId', 'x', 'y'], message: 'bundleId, x, and y are required' }],
  }),
};

// Helper function for executing maxe commands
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

    if (result.error) {
      log(
        'warn',
        `${LOG_PREFIX}: Command '${commandName}' produced stderr output but exited successfully. Output: ${result.error}`,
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
