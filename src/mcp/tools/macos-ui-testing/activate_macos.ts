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

// Define schema
const baseActivateSchema = z.object({
  bundleId: z.string().min(1, { message: 'Bundle ID must be non-empty' }),
});

type ActivateParams = z.infer<typeof baseActivateSchema>;

const publicSchemaObject = z.strictObject(baseActivateSchema.shape);

const LOG_PREFIX = '[MAXe]';

export async function activateLogic(
  params: ActivateParams,
  executor: CommandExecutor,
  maxeHelpers: MaxeHelpers = {
    getMaxePath,
    getBundledMaxeEnvironment,
    createMaxeNotAvailableResponse,
  },
): Promise<ToolResponse> {
  const toolName = 'activate_macos';
  const { bundleId } = params;

  log('info', `${LOG_PREFIX}/${toolName}: Activating ${bundleId}`);

  const commandArgs = ['activate', '--bundle-id', bundleId];

  try {
    await executeMaxeCommand(commandArgs, bundleId, 'activate', executor, maxeHelpers);
    log('info', `${LOG_PREFIX}/${toolName}: Success for ${bundleId}`);

    return createTextResponse(
      `Application '${bundleId}' activated successfully (brought to foreground).`,
    );
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    log('error', `${LOG_PREFIX}/${toolName}: Failed - ${errorMessage}`);

    if (error instanceof DependencyError) {
      return maxeHelpers.createMaxeNotAvailableResponse();
    } else if (error instanceof MaxeError) {
      return createErrorResponse(
        `Failed to activate '${bundleId}': ${error.message}`,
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
  name: 'activate_macos',
  description:
    'Bring a macOS application to the foreground. Use this before performing UI interactions to ensure the app is visible and focused.',
  schema: getSessionAwareToolSchemaShape({
    sessionAware: publicSchemaObject,
    legacy: baseActivateSchema,
  }),
  annotations: {
    title: 'Activate macOS App',
    destructiveHint: false,
  },
  handler: createSessionAwareTool<ActivateParams>({
    internalSchema: baseActivateSchema as unknown as z.ZodType<ActivateParams, unknown>,
    logicFunction: (params: ActivateParams, executor: CommandExecutor) =>
      activateLogic(params, executor, {
        getMaxePath,
        getBundledMaxeEnvironment,
        createMaxeNotAvailableResponse,
      }),
    getExecutor: getDefaultCommandExecutor,
    requirements: [{ allOf: ['bundleId'], message: 'bundleId is required' }],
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
