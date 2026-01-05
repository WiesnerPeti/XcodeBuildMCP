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

export interface MaxeHelpers {
  getMaxePath: () => string | null;
  getBundledMaxeEnvironment: () => Record<string, string>;
  createMaxeNotAvailableResponse: () => ToolResponse;
}

const baseSwipeSchema = z.object({
  bundleId: z.string().min(1, { message: 'Bundle ID must be non-empty' }),
  startX: z.number({ message: 'Start X coordinate is required' }),
  startY: z.number({ message: 'Start Y coordinate is required' }),
  endX: z.number({ message: 'End X coordinate is required' }),
  endY: z.number({ message: 'End Y coordinate is required' }),
  windowIndex: z.number().int().min(0).default(0),
  duration: z.number().min(0.1).max(10).default(0.3),
});

type SwipeParams = z.infer<typeof baseSwipeSchema>;

const publicSchemaObject = z.strictObject(baseSwipeSchema.shape);

const LOG_PREFIX = '[MAXe]';

export async function swipeLogic(
  params: SwipeParams,
  executor: CommandExecutor,
  maxeHelpers: MaxeHelpers = {
    getMaxePath,
    getBundledMaxeEnvironment,
    createMaxeNotAvailableResponse,
  },
): Promise<ToolResponse> {
  const toolName = 'swipe_macos';
  const { bundleId, startX, startY, endX, endY, windowIndex, duration } = params;

  const actionDescription = `Swipe from (${startX}, ${startY}) to (${endX}, ${endY})`;

  log('info', `${LOG_PREFIX}/${toolName}: ${actionDescription} on ${bundleId}`);

  const commandArgs = [
    'swipe',
    '--bundle-id',
    bundleId,
    '--start-x',
    String(startX),
    '--start-y',
    String(startY),
    '--end-x',
    String(endX),
    '--end-y',
    String(endY),
    '--window-index',
    String(windowIndex),
    '--duration',
    String(duration),
  ];

  try {
    await executeMaxeCommand(commandArgs, bundleId, 'swipe', executor, maxeHelpers);
    log('info', `${LOG_PREFIX}/${toolName}: Success for ${bundleId}`);

    return createTextResponse(
      `${actionDescription} simulated successfully on '${bundleId}' (duration: ${duration}s).`,
    );
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    log('error', `${LOG_PREFIX}/${toolName}: Failed - ${errorMessage}`);

    if (error instanceof DependencyError) {
      return maxeHelpers.createMaxeNotAvailableResponse();
    } else if (error instanceof MaxeError) {
      return createErrorResponse(
        `Failed to simulate swipe on '${bundleId}': ${error.message}`,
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
  name: 'swipe_macos',
  description:
    'Simulate a swipe/drag gesture in a macOS application window. Use describe_macos_ui first to get precise coordinates. Coordinates are window-relative points.',
  schema: getSessionAwareToolSchemaShape({
    sessionAware: publicSchemaObject,
    legacy: baseSwipeSchema,
  }),
  annotations: {
    title: 'Swipe macOS',
    destructiveHint: true,
  },
  handler: createSessionAwareTool<SwipeParams>({
    internalSchema: baseSwipeSchema as unknown as z.ZodType<SwipeParams, unknown>,
    logicFunction: (params: SwipeParams, executor: CommandExecutor) =>
      swipeLogic(params, executor, {
        getMaxePath,
        getBundledMaxeEnvironment,
        createMaxeNotAvailableResponse,
      }),
    getExecutor: getDefaultCommandExecutor,
    requirements: [
      { allOf: ['bundleId', 'startX', 'startY', 'endX', 'endY'], message: 'bundleId and coordinates are required' },
    ],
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
