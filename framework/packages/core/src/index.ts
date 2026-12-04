export * from './config'
export * from './adapters-config'
export * from './deploy-config'
export * from './plugins'
export * from './macros'
export * from './dev'
export * from './build'
export * from './server-dev'
export * from './server-prod'
export {
	logger,
	createLogger,
	dexLoggerPlugin,
	installConsoleCapture,
	installFetchLogging,
	type DexLogLevel,
	type DexLoggerOptions,
	type DexLogger,
	type DexLoggerPluginOptions,
} from '@dex/server'
