import glob = require("glob");
import path = require("path");
import fs = require("fs-extra")
import ts = require("typescript")

interface Options {
    tsConfig?: string;
    mode?: "esm" | "cjs";
}

export function runTypeScriptBuild(outDir, opts?: Options) {
    const tsConfig = opts?.tsConfig || path.resolve("tsconfig.json");
    const mode = opts?.mode || 'esm';

    const tsconfigjson = ts.parseConfigFileTextToJson(tsConfig, ts.sys.readFile(tsConfig))
    const parsedConfig = ts.parseJsonConfigFileContent(tsconfigjson.config, ts.sys, path.dirname(tsConfig));
    const { options, fileNames } = parsedConfig;
    if (mode == 'cjs') {
        options.module = ts.ModuleKind.CommonJS;
        options.target = ts.ScriptTarget.ES2017;
    }

    const relativeTsConfig = path.relative('./', tsConfig).replace('src/', '')
    options.outDir = path.join(outDir, path.dirname(relativeTsConfig))
    console.log(`Running typescript build in ${options.outDir}/`)
    fs.removeSync(options.outDir)

    const host = ts.createCompilerHost(options, true)
    const prog = ts.createProgram(fileNames, options, host)
    const result = prog.emit()
    if (result.emitSkipped) {
        const message = result.diagnostics
            .map(
                d =>
                    `${ts.DiagnosticCategory[d.category]} ${d.code} (${d.file}:${d.start}): ${
                        d.messageText
                    }`
            )
            .join("\n")

        throw new Error(`Failed to compile typescript:\n\n${message}`)
    }
}

// make sure we're in the right folder
process.chdir(path.resolve(__dirname, ".."))

runTypeScriptBuild('lib')

runTypeScriptBuild('cjs', { mode: 'cjs' })
