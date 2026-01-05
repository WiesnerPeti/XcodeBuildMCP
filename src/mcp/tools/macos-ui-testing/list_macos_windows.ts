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
const baseListWindowsSchema = z.object({
  bundleId: z.string().min(1, { message: 'Bundle ID must be non-empty' }),
});

type ListWindowsParams = z.infer<typeof baseListWindowsSchema>;

const publicSchemaObject = z.strictObject(baseListWindowsSchema.shape);

const LOG_PREFIX = '[MAXe]';

export async function listWindowsLogic(
  params: ListWindowsParams,
  executor: CommandExecutor,
  maxeHelpers: MaxeHelpers = {
    getMaxePath,
    getBundledMaxeEnvironment,
    createMaxeNotAvailableResponse,
  },
): Promise<ToolResponse> {
  const toolName = 'list_macos_windows';
  const { bundleId } = params;

  log('info', `${LOG_PREFIX}/${toolName}: Listing windows for ${bundleId}`);

  const commandArgs = ['list-windows', '--bundle-id', bundleId];

  try {
    const output = await executeMaxeCommand(commandArgs, bundleId, 'list-windows', executor, maxeHelpers);
    log('info', `${LOG_PREFIX}/${toolName}: Success for ${bundleId}`);

    // Parse and format the output
    let responseText: string;
    try {
      const parsed = JSON.parse(output);
      responseText = JSON.stringify(parsed, null, 2);
    } catch {
      responseText = output;
    }

    return {
      content: [
        {
          type: 'text',
          text: `Windows for macOS app '${bundleId}':\n\`\`\`json\n${responseText}\n\`\`\``,
        },
        {
          type: 'text',
          text: `**Usage:**
- Use the window index with --window-index in describe_macos_ui or tap_macos
- Window at index 0 is typically the frontmost window`,
        },
      ],
    };
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    log('error', `${LOG_PREFIX}/${toolName}: Failed - ${errorMessage}`);

    if (error instanceof DependencyError) {
      return maxeHelpers.createMaxeNotAvailableResponse();
    } else if (error instanceof MaxeError) {
      return createErrorResponse(
        `Failed to list windows for '${bundleId}': ${error.message}`,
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
  name: 'list_macos_windows',
  description:
    'List all windows for a macOS application. Returns window indices, titles, and frame coordinates. Use this to determine which window to target with describe_macos_ui or tap_macos.',
  schema: getSessionAwareToolSchemaShape({
    sessionAware: publicSchemaObject,
    legacy: baseListWindowsSchema,
  }),
  annotations: {
    title: 'List macOS Windows',
    readOnlyHint: true,
  },
  handler: createSessionAwareTool<ListWindowsParams>({
    internalSchema: baseListWindowsSchema as unknown as z.ZodType<ListWindowsParams, unknown>,
    logicFunction: (params: ListWindowsParams, executor: CommandExecutor) =>
      listWindowsLogic(params, executor, {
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
): Promise<string> {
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

    return result.output?.trim() ?? '';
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
