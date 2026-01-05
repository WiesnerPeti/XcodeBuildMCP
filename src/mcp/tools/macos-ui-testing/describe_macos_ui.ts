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
const baseDescribeUISchema = z.object({
  bundleId: z.string().min(1, { message: 'Bundle ID must be non-empty' }),
  windowIndex: z.number().int().min(0).optional(),
  maxDepth: z.number().int().min(1).max(50).default(10),
  includeHidden: z.boolean().default(false),
});

type DescribeUIParams = z.infer<typeof baseDescribeUISchema>;

const publicSchemaObject = z.strictObject(baseDescribeUISchema.shape);

const LOG_PREFIX = '[MAXe]';

// Track describe_ui calls for coordinate warnings in other tools
export const describeUITimestamps = new Map<string, { timestamp: number }>();

export async function describeUILogic(
  params: DescribeUIParams,
  executor: CommandExecutor,
  maxeHelpers: MaxeHelpers = {
    getMaxePath,
    getBundledMaxeEnvironment,
    createMaxeNotAvailableResponse,
  },
): Promise<ToolResponse> {
  const toolName = 'describe_macos_ui';
  const { bundleId, windowIndex, maxDepth, includeHidden } = params;

  log('info', `${LOG_PREFIX}/${toolName}: Starting for ${bundleId}`);

  const commandArgs = ['describe-ui', '--bundle-id', bundleId, '--max-depth', String(maxDepth)];

  if (windowIndex !== undefined) {
    commandArgs.push('--window-index', String(windowIndex));
  }

  if (includeHidden) {
    commandArgs.push('--include-hidden');
  }

  try {
    const output = await executeMaxeCommand(commandArgs, bundleId, 'describe-ui', executor, maxeHelpers);

    // Update timestamp for coordinate warnings
    describeUITimestamps.set(bundleId, { timestamp: Date.now() });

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
          text: `Accessibility hierarchy for macOS app retrieved successfully:\n\`\`\`json\n${responseText}\n\`\`\``,
        },
        {
          type: 'text',
          text: `**Next Steps:**
- Use frame coordinates for tap/swipe (center: x+width/2, y+height/2)
- Coordinates are window-relative (points, not pixels)
- Re-run describe_macos_ui after layout changes
- Use activate_macos to bring the app to foreground before interactions`,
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
        `Failed to describe UI for '${bundleId}': ${error.message}`,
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
  name: 'describe_macos_ui',
  description:
    'Get the accessibility UI hierarchy of a running macOS application (Mac Catalyst or iOS on Mac). Returns element types, identifiers, labels, and frame coordinates for UI automation.',
  schema: getSessionAwareToolSchemaShape({
    sessionAware: publicSchemaObject,
    legacy: baseDescribeUISchema,
  }),
  annotations: {
    title: 'Describe macOS UI',
    readOnlyHint: true,
  },
  handler: createSessionAwareTool<DescribeUIParams>({
    internalSchema: baseDescribeUISchema as unknown as z.ZodType<DescribeUIParams, unknown>,
    logicFunction: (params: DescribeUIParams, executor: CommandExecutor) =>
      describeUILogic(params, executor, {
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
