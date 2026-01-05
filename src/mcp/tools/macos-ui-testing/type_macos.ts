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

const baseTypeSchema = z.object({
  bundleId: z.string().min(1, { message: 'Bundle ID must be non-empty' }),
  text: z.string().min(1, { message: 'Text must be non-empty' }),
  delay: z.number().min(0).max(1).default(0.01),
});

type TypeParams = z.infer<typeof baseTypeSchema>;

const publicSchemaObject = z.strictObject(baseTypeSchema.shape);

const LOG_PREFIX = '[MAXe]';

export async function typeLogic(
  params: TypeParams,
  executor: CommandExecutor,
  maxeHelpers: MaxeHelpers = {
    getMaxePath,
    getBundledMaxeEnvironment,
    createMaxeNotAvailableResponse,
  },
): Promise<ToolResponse> {
  const toolName = 'type_macos';
  const { bundleId, text, delay } = params;

  log('info', `${LOG_PREFIX}/${toolName}: Typing ${text.length} characters on ${bundleId}`);

  const commandArgs = [
    'type',
    '--bundle-id',
    bundleId,
    '--text',
    text,
    '--delay',
    String(delay),
  ];

  try {
    await executeMaxeCommand(commandArgs, bundleId, 'type', executor, maxeHelpers);
    log('info', `${LOG_PREFIX}/${toolName}: Success for ${bundleId}`);

    return createTextResponse(
      `Typed ${text.length} character(s) successfully on '${bundleId}'.`,
    );
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    log('error', `${LOG_PREFIX}/${toolName}: Failed - ${errorMessage}`);

    if (error instanceof DependencyError) {
      return maxeHelpers.createMaxeNotAvailableResponse();
    } else if (error instanceof MaxeError) {
      return createErrorResponse(
        `Failed to type text on '${bundleId}': ${error.message}`,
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
  name: 'type_macos',
  description:
    'Type text into the focused element of a macOS application. Make sure the target text field is focused before typing (use tap_macos to click on it first).',
  schema: getSessionAwareToolSchemaShape({
    sessionAware: publicSchemaObject,
    legacy: baseTypeSchema,
  }),
  annotations: {
    title: 'Type macOS',
    destructiveHint: true,
  },
  handler: createSessionAwareTool<TypeParams>({
    internalSchema: baseTypeSchema as unknown as z.ZodType<TypeParams, unknown>,
    logicFunction: (params: TypeParams, executor: CommandExecutor) =>
      typeLogic(params, executor, {
        getMaxePath,
        getBundledMaxeEnvironment,
        createMaxeNotAvailableResponse,
      }),
    getExecutor: getDefaultCommandExecutor,
    requirements: [{ allOf: ['bundleId', 'text'], message: 'bundleId and text are required' }],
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
