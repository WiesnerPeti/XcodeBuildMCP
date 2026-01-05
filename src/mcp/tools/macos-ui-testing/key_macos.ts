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

const baseKeySchema = z.object({
  bundleId: z.string().min(1, { message: 'Bundle ID must be non-empty' }),
  key: z.string().min(1, { message: 'Key must be non-empty' }),
  modifiers: z.string().optional(),
});

type KeyParams = z.infer<typeof baseKeySchema>;

const publicSchemaObject = z.strictObject(baseKeySchema.shape);

const LOG_PREFIX = '[MAXe]';

export async function keyLogic(
  params: KeyParams,
  executor: CommandExecutor,
  maxeHelpers: MaxeHelpers = {
    getMaxePath,
    getBundledMaxeEnvironment,
    createMaxeNotAvailableResponse,
  },
): Promise<ToolResponse> {
  const toolName = 'key_macos';
  const { bundleId, key, modifiers } = params;

  const modifierStr = modifiers ? `+${modifiers}` : '';
  const actionDescription = `Key press: ${modifiers ? modifiers + '+' : ''}${key}`;

  log('info', `${LOG_PREFIX}/${toolName}: ${actionDescription} on ${bundleId}`);

  const commandArgs = ['key', '--bundle-id', bundleId, '--key', key];

  if (modifiers) {
    commandArgs.push('--modifiers', modifiers);
  }

  try {
    await executeMaxeCommand(commandArgs, bundleId, 'key', executor, maxeHelpers);
    log('info', `${LOG_PREFIX}/${toolName}: Success for ${bundleId}`);

    return createTextResponse(`${actionDescription} simulated successfully on '${bundleId}'.`);
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    log('error', `${LOG_PREFIX}/${toolName}: Failed - ${errorMessage}`);

    if (error instanceof DependencyError) {
      return maxeHelpers.createMaxeNotAvailableResponse();
    } else if (error instanceof MaxeError) {
      return createErrorResponse(
        `Failed to simulate key press on '${bundleId}': ${error.message}`,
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
  name: 'key_macos',
  description:
    'Press a keyboard key or shortcut in a macOS application. Supports keys: a-z, 0-9, enter, tab, escape, space, delete, f1-f12, arrow keys. Modifiers: command, shift, option, control (comma-separated).',
  schema: getSessionAwareToolSchemaShape({
    sessionAware: publicSchemaObject,
    legacy: baseKeySchema,
  }),
  annotations: {
    title: 'Key macOS',
    destructiveHint: true,
  },
  handler: createSessionAwareTool<KeyParams>({
    internalSchema: baseKeySchema as unknown as z.ZodType<KeyParams, unknown>,
    logicFunction: (params: KeyParams, executor: CommandExecutor) =>
      keyLogic(params, executor, {
        getMaxePath,
        getBundledMaxeEnvironment,
        createMaxeNotAvailableResponse,
      }),
    getExecutor: getDefaultCommandExecutor,
    requirements: [{ allOf: ['bundleId', 'key'], message: 'bundleId and key are required' }],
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
