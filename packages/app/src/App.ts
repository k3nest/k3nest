import {Application, type ILogger} from 'lakutata'
import {config} from './config/Config.js'

Application
    .run((): ReturnType<typeof config> => config())
    .onLaunched((app: Application, log: ILogger): void => {
        log.info('%s started in %s mode', app.appName, app.mode())
        //The page with the sign-in says nothing of it: anybody can open it, and nobody needs to know how k3nest is deployed (user's
        //wish, 2026-12-19)
        log.info('If no administrator can sign in, or none has been appointed, run "docker exec <container> k3nest admin link". It prints a one-time link to reset a password or sign in for an emergency')
    })
    .onUncaughtException((error: Error, log: ILogger): void => log.error(error, 'Uncaught exception, the supervisor keeps running: %s', error.message))
    .onFatalException((error: Error, log: ILogger): void => log.error('The supervisor cannot start: %s', error.message))
