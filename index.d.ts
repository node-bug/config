/**
 * Configuration reader for Node.js applications
 *
 * @param appName - The name of the application to load configuration for
 * @param argv - Arguments to parse (defaults to process.argv.slice(2))
 * @returns The merged configuration object
 */
export default function getConfig<T = Record<string, unknown>>(
  appName: string,
  argv?: string[],
): T
