import {Application, type ILogger} from 'lakutata'
import {config} from './config/Config.js'

Application
    .run((): ReturnType<typeof config> => config())
    .onLaunched((app: Application, log: ILogger): void => log.info('%s started in %s mode', app.appName, app.mode()))
    .onUncaughtException((error: Error, log: ILogger): void => log.error(error, 'Uncaught exception, the supervisor keeps running: %s', error.message))
    .onFatalException((error: Error, log: ILogger): void => log.error('The supervisor cannot start: %s', error.message))
