import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __require = /* @__PURE__ */ ((x) => typeof require !== "undefined" ? require : typeof Proxy !== "undefined" ? new Proxy(x, {
  get: (a, b) => (typeof require !== "undefined" ? require : a)[b]
}) : x)(function(x) {
  if (typeof require !== "undefined") return require.apply(this, arguments);
  throw Error('Dynamic require of "' + x + '" is not supported');
});
var __commonJS = (cb, mod) => function __require2() {
  return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// node_modules/isexe/windows.js
var require_windows = __commonJS({
  "node_modules/isexe/windows.js"(exports, module) {
    module.exports = isexe;
    isexe.sync = sync;
    var fs = __require("fs");
    function checkPathExt(path, options) {
      var pathext = options.pathExt !== void 0 ? options.pathExt : process.env.PATHEXT;
      if (!pathext) {
        return true;
      }
      pathext = pathext.split(";");
      if (pathext.indexOf("") !== -1) {
        return true;
      }
      for (var i = 0; i < pathext.length; i++) {
        var p = pathext[i].toLowerCase();
        if (p && path.substr(-p.length).toLowerCase() === p) {
          return true;
        }
      }
      return false;
    }
    function checkStat(stat, path, options) {
      if (!stat.isSymbolicLink() && !stat.isFile()) {
        return false;
      }
      return checkPathExt(path, options);
    }
    function isexe(path, options, cb) {
      fs.stat(path, function(er, stat) {
        cb(er, er ? false : checkStat(stat, path, options));
      });
    }
    function sync(path, options) {
      return checkStat(fs.statSync(path), path, options);
    }
  }
});

// node_modules/isexe/mode.js
var require_mode = __commonJS({
  "node_modules/isexe/mode.js"(exports, module) {
    module.exports = isexe;
    isexe.sync = sync;
    var fs = __require("fs");
    function isexe(path, options, cb) {
      fs.stat(path, function(er, stat) {
        cb(er, er ? false : checkStat(stat, options));
      });
    }
    function sync(path, options) {
      return checkStat(fs.statSync(path), options);
    }
    function checkStat(stat, options) {
      return stat.isFile() && checkMode(stat, options);
    }
    function checkMode(stat, options) {
      var mod = stat.mode;
      var uid = stat.uid;
      var gid = stat.gid;
      var myUid = options.uid !== void 0 ? options.uid : process.getuid && process.getuid();
      var myGid = options.gid !== void 0 ? options.gid : process.getgid && process.getgid();
      var u = parseInt("100", 8);
      var g = parseInt("010", 8);
      var o = parseInt("001", 8);
      var ug = u | g;
      var ret = mod & o || mod & g && gid === myGid || mod & u && uid === myUid || mod & ug && myUid === 0;
      return ret;
    }
  }
});

// node_modules/isexe/index.js
var require_isexe = __commonJS({
  "node_modules/isexe/index.js"(exports, module) {
    var fs = __require("fs");
    var core;
    if (process.platform === "win32" || global.TESTING_WINDOWS) {
      core = require_windows();
    } else {
      core = require_mode();
    }
    module.exports = isexe;
    isexe.sync = sync;
    function isexe(path, options, cb) {
      if (typeof options === "function") {
        cb = options;
        options = {};
      }
      if (!cb) {
        if (typeof Promise !== "function") {
          throw new TypeError("callback not provided");
        }
        return new Promise(function(resolve8, reject) {
          isexe(path, options || {}, function(er, is) {
            if (er) {
              reject(er);
            } else {
              resolve8(is);
            }
          });
        });
      }
      core(path, options || {}, function(er, is) {
        if (er) {
          if (er.code === "EACCES" || options && options.ignoreErrors) {
            er = null;
            is = false;
          }
        }
        cb(er, is);
      });
    }
    function sync(path, options) {
      try {
        return core.sync(path, options || {});
      } catch (er) {
        if (options && options.ignoreErrors || er.code === "EACCES") {
          return false;
        } else {
          throw er;
        }
      }
    }
  }
});

// node_modules/which/which.js
var require_which = __commonJS({
  "node_modules/which/which.js"(exports, module) {
    var isWindows = process.platform === "win32" || process.env.OSTYPE === "cygwin" || process.env.OSTYPE === "msys";
    var path = __require("path");
    var COLON = isWindows ? ";" : ":";
    var isexe = require_isexe();
    var getNotFoundError = (cmd) => Object.assign(new Error(`not found: ${cmd}`), { code: "ENOENT" });
    var getPathInfo = (cmd, opt) => {
      const colon = opt.colon || COLON;
      const pathEnv = cmd.match(/\//) || isWindows && cmd.match(/\\/) ? [""] : [
        // windows always checks the cwd first
        ...isWindows ? [process.cwd()] : [],
        ...(opt.path || process.env.PATH || /* istanbul ignore next: very unusual */
        "").split(colon)
      ];
      const pathExtExe = isWindows ? opt.pathExt || process.env.PATHEXT || ".EXE;.CMD;.BAT;.COM" : "";
      const pathExt = isWindows ? pathExtExe.split(colon) : [""];
      if (isWindows) {
        if (cmd.indexOf(".") !== -1 && pathExt[0] !== "")
          pathExt.unshift("");
      }
      return {
        pathEnv,
        pathExt,
        pathExtExe
      };
    };
    var which = (cmd, opt, cb) => {
      if (typeof opt === "function") {
        cb = opt;
        opt = {};
      }
      if (!opt)
        opt = {};
      const { pathEnv, pathExt, pathExtExe } = getPathInfo(cmd, opt);
      const found = [];
      const step = (i) => new Promise((resolve8, reject) => {
        if (i === pathEnv.length)
          return opt.all && found.length ? resolve8(found) : reject(getNotFoundError(cmd));
        const ppRaw = pathEnv[i];
        const pathPart = /^".*"$/.test(ppRaw) ? ppRaw.slice(1, -1) : ppRaw;
        const pCmd = path.join(pathPart, cmd);
        const p = !pathPart && /^\.[\\\/]/.test(cmd) ? cmd.slice(0, 2) + pCmd : pCmd;
        resolve8(subStep(p, i, 0));
      });
      const subStep = (p, i, ii) => new Promise((resolve8, reject) => {
        if (ii === pathExt.length)
          return resolve8(step(i + 1));
        const ext = pathExt[ii];
        isexe(p + ext, { pathExt: pathExtExe }, (er, is) => {
          if (!er && is) {
            if (opt.all)
              found.push(p + ext);
            else
              return resolve8(p + ext);
          }
          return resolve8(subStep(p, i, ii + 1));
        });
      });
      return cb ? step(0).then((res) => cb(null, res), cb) : step(0);
    };
    var whichSync = (cmd, opt) => {
      opt = opt || {};
      const { pathEnv, pathExt, pathExtExe } = getPathInfo(cmd, opt);
      const found = [];
      for (let i = 0; i < pathEnv.length; i++) {
        const ppRaw = pathEnv[i];
        const pathPart = /^".*"$/.test(ppRaw) ? ppRaw.slice(1, -1) : ppRaw;
        const pCmd = path.join(pathPart, cmd);
        const p = !pathPart && /^\.[\\\/]/.test(cmd) ? cmd.slice(0, 2) + pCmd : pCmd;
        for (let j = 0; j < pathExt.length; j++) {
          const cur = p + pathExt[j];
          try {
            const is = isexe.sync(cur, { pathExt: pathExtExe });
            if (is) {
              if (opt.all)
                found.push(cur);
              else
                return cur;
            }
          } catch (ex) {
          }
        }
      }
      if (opt.all && found.length)
        return found;
      if (opt.nothrow)
        return null;
      throw getNotFoundError(cmd);
    };
    module.exports = which;
    which.sync = whichSync;
  }
});

// node_modules/path-key/index.js
var require_path_key = __commonJS({
  "node_modules/path-key/index.js"(exports, module) {
    "use strict";
    var pathKey = (options = {}) => {
      const environment = options.env || process.env;
      const platform2 = options.platform || process.platform;
      if (platform2 !== "win32") {
        return "PATH";
      }
      return Object.keys(environment).reverse().find((key) => key.toUpperCase() === "PATH") || "Path";
    };
    module.exports = pathKey;
    module.exports.default = pathKey;
  }
});

// node_modules/cross-spawn/lib/util/resolveCommand.js
var require_resolveCommand = __commonJS({
  "node_modules/cross-spawn/lib/util/resolveCommand.js"(exports, module) {
    "use strict";
    var path = __require("path");
    var which = require_which();
    var getPathKey = require_path_key();
    function resolveCommandAttempt(parsed, withoutPathExt) {
      const env = parsed.options.env || process.env;
      const cwd = process.cwd();
      const hasCustomCwd = parsed.options.cwd != null;
      const shouldSwitchCwd = hasCustomCwd && process.chdir !== void 0 && !process.chdir.disabled;
      if (shouldSwitchCwd) {
        try {
          process.chdir(parsed.options.cwd);
        } catch (err) {
        }
      }
      let resolved;
      try {
        resolved = which.sync(parsed.command, {
          path: env[getPathKey({ env })],
          pathExt: withoutPathExt ? path.delimiter : void 0
        });
      } catch (e) {
      } finally {
        if (shouldSwitchCwd) {
          process.chdir(cwd);
        }
      }
      if (resolved) {
        resolved = path.resolve(hasCustomCwd ? parsed.options.cwd : "", resolved);
      }
      return resolved;
    }
    function resolveCommand(parsed) {
      return resolveCommandAttempt(parsed) || resolveCommandAttempt(parsed, true);
    }
    module.exports = resolveCommand;
  }
});

// node_modules/cross-spawn/lib/util/escape.js
var require_escape = __commonJS({
  "node_modules/cross-spawn/lib/util/escape.js"(exports, module) {
    "use strict";
    var metaCharsRegExp = /([()\][%!^"`<>&|;, *?])/g;
    function escapeCommand(arg) {
      arg = arg.replace(metaCharsRegExp, "^$1");
      return arg;
    }
    function escapeArgument(arg, doubleEscapeMetaChars) {
      arg = `${arg}`;
      arg = arg.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"');
      arg = arg.replace(/(?=(\\+?)?)\1$/, "$1$1");
      arg = `"${arg}"`;
      arg = arg.replace(metaCharsRegExp, "^$1");
      if (doubleEscapeMetaChars) {
        arg = arg.replace(metaCharsRegExp, "^$1");
      }
      return arg;
    }
    module.exports.command = escapeCommand;
    module.exports.argument = escapeArgument;
  }
});

// node_modules/shebang-regex/index.js
var require_shebang_regex = __commonJS({
  "node_modules/shebang-regex/index.js"(exports, module) {
    "use strict";
    module.exports = /^#!(.*)/;
  }
});

// node_modules/shebang-command/index.js
var require_shebang_command = __commonJS({
  "node_modules/shebang-command/index.js"(exports, module) {
    "use strict";
    var shebangRegex = require_shebang_regex();
    module.exports = (string3 = "") => {
      const match = string3.match(shebangRegex);
      if (!match) {
        return null;
      }
      const [path, argument] = match[0].replace(/#! ?/, "").split(" ");
      const binary = path.split("/").pop();
      if (binary === "env") {
        return argument;
      }
      return argument ? `${binary} ${argument}` : binary;
    };
  }
});

// node_modules/cross-spawn/lib/util/readShebang.js
var require_readShebang = __commonJS({
  "node_modules/cross-spawn/lib/util/readShebang.js"(exports, module) {
    "use strict";
    var fs = __require("fs");
    var shebangCommand = require_shebang_command();
    function readShebang(command) {
      const size = 150;
      const buffer = Buffer.alloc(size);
      let fd;
      try {
        fd = fs.openSync(command, "r");
        fs.readSync(fd, buffer, 0, size, 0);
        fs.closeSync(fd);
      } catch (e) {
      }
      return shebangCommand(buffer.toString());
    }
    module.exports = readShebang;
  }
});

// node_modules/cross-spawn/lib/parse.js
var require_parse = __commonJS({
  "node_modules/cross-spawn/lib/parse.js"(exports, module) {
    "use strict";
    var path = __require("path");
    var resolveCommand = require_resolveCommand();
    var escape = require_escape();
    var readShebang = require_readShebang();
    var isWin = process.platform === "win32";
    var isExecutableRegExp = /\.(?:com|exe)$/i;
    var isCmdShimRegExp = /node_modules[\\/].bin[\\/][^\\/]+\.cmd$/i;
    function detectShebang(parsed) {
      parsed.file = resolveCommand(parsed);
      const shebang = parsed.file && readShebang(parsed.file);
      if (shebang) {
        parsed.args.unshift(parsed.file);
        parsed.command = shebang;
        return resolveCommand(parsed);
      }
      return parsed.file;
    }
    function parseNonShell(parsed) {
      if (!isWin) {
        return parsed;
      }
      const commandFile = detectShebang(parsed);
      const needsShell = !isExecutableRegExp.test(commandFile);
      if (parsed.options.forceShell || needsShell) {
        const needsDoubleEscapeMetaChars = isCmdShimRegExp.test(commandFile);
        parsed.command = path.normalize(parsed.command);
        parsed.command = escape.command(parsed.command);
        parsed.args = parsed.args.map((arg) => escape.argument(arg, needsDoubleEscapeMetaChars));
        const shellCommand = [parsed.command].concat(parsed.args).join(" ");
        parsed.args = ["/d", "/s", "/c", `"${shellCommand}"`];
        parsed.command = process.env.comspec || "cmd.exe";
        parsed.options.windowsVerbatimArguments = true;
      }
      return parsed;
    }
    function parse2(command, args, options) {
      if (args && !Array.isArray(args)) {
        options = args;
        args = null;
      }
      args = args ? args.slice(0) : [];
      options = Object.assign({}, options);
      const parsed = {
        command,
        args,
        options,
        file: void 0,
        original: {
          command,
          args
        }
      };
      return options.shell ? parsed : parseNonShell(parsed);
    }
    module.exports = parse2;
  }
});

// node_modules/cross-spawn/lib/enoent.js
var require_enoent = __commonJS({
  "node_modules/cross-spawn/lib/enoent.js"(exports, module) {
    "use strict";
    var isWin = process.platform === "win32";
    function notFoundError(original, syscall) {
      return Object.assign(new Error(`${syscall} ${original.command} ENOENT`), {
        code: "ENOENT",
        errno: "ENOENT",
        syscall: `${syscall} ${original.command}`,
        path: original.command,
        spawnargs: original.args
      });
    }
    function hookChildProcess(cp, parsed) {
      if (!isWin) {
        return;
      }
      const originalEmit = cp.emit;
      cp.emit = function(name, arg1) {
        if (name === "exit") {
          const err = verifyENOENT(arg1, parsed);
          if (err) {
            return originalEmit.call(cp, "error", err);
          }
        }
        return originalEmit.apply(cp, arguments);
      };
    }
    function verifyENOENT(status, parsed) {
      if (isWin && status === 1 && !parsed.file) {
        return notFoundError(parsed.original, "spawn");
      }
      return null;
    }
    function verifyENOENTSync(status, parsed) {
      if (isWin && status === 1 && !parsed.file) {
        return notFoundError(parsed.original, "spawnSync");
      }
      return null;
    }
    module.exports = {
      hookChildProcess,
      verifyENOENT,
      verifyENOENTSync,
      notFoundError
    };
  }
});

// node_modules/cross-spawn/index.js
var require_cross_spawn = __commonJS({
  "node_modules/cross-spawn/index.js"(exports, module) {
    "use strict";
    var cp = __require("child_process");
    var parse2 = require_parse();
    var enoent = require_enoent();
    function spawn2(command, args, options) {
      const parsed = parse2(command, args, options);
      const spawned = cp.spawn(parsed.command, parsed.args, parsed.options);
      enoent.hookChildProcess(spawned, parsed);
      return spawned;
    }
    function spawnSync2(command, args, options) {
      const parsed = parse2(command, args, options);
      const result = cp.spawnSync(parsed.command, parsed.args, parsed.options);
      result.error = result.error || enoent.verifyENOENTSync(result.status, parsed);
      return result;
    }
    module.exports = spawn2;
    module.exports.spawn = spawn2;
    module.exports.sync = spawnSync2;
    module.exports._parse = parse2;
    module.exports._enoent = enoent;
  }
});

// node_modules/@agentclientprotocol/sdk/dist/core/jsonrpc.js
var CANCEL_REQUEST_METHOD = "$/cancel_request";
function treatSessionNotFoundAsSuccess(method, response, success) {
  if (method !== "session/close" && method !== "session/delete") {
    return response;
  }
  return response.catch((error2) => {
    if (error2 instanceof RequestError && error2.code === -32002) {
      return success();
    }
    throw error2;
  });
}
function isRequestMessage(value) {
  return isJsonRpcEnvelope(value) && "id" in value && typeof value["method"] === "string" && isJsonRpcId(value["id"]);
}
function isResponseMessage(value) {
  if (!isJsonRpcEnvelope(value) || "method" in value) {
    return false;
  }
  if (!("id" in value) || !isJsonRpcId(value["id"])) {
    return false;
  }
  const hasResult = Object.hasOwn(value, "result");
  const hasError = Object.hasOwn(value, "error");
  if (hasResult === hasError) {
    return false;
  }
  return !hasError || isErrorResponse(value["error"]);
}
function isNotificationMessage(value) {
  return isJsonRpcEnvelope(value) && !("id" in value) && typeof value["method"] === "string";
}
function isRecord(value) {
  return typeof value === "object" && value !== null;
}
function isJsonRpcEnvelope(value) {
  return isRecord(value) && value["jsonrpc"] === "2.0";
}
function isJsonRpcId(value) {
  return value === null || typeof value === "string" || typeof value === "number" && Number.isFinite(value);
}
function isResponseShapedMessage(value) {
  return isRecord(value) && !("method" in value) && ("id" in value || "result" in value || "error" in value);
}
function cancelRequestId(params) {
  if (!isRecord(params) || !isJsonRpcId(params["requestId"])) {
    return void 0;
  }
  return params["requestId"];
}
function isErrorResponse(value) {
  return isRecord(value) && typeof value["code"] === "number" && Number.isInteger(value["code"]) && typeof value["message"] === "string";
}
var Handled = {
  /**
   * Marks a message as handled.
   */
  yes() {
    return { handled: true };
  },
  /**
   * Leaves a message unhandled so later handlers can process it.
   */
  no(message, retry = false) {
    return { handled: false, message, retry };
  }
};
var taskChannel;
var tasksAwaited = [];
function openTaskChannel() {
  const { port1: receiver, port2: sender } = new MessageChannel();
  const channel = { sender, receiver };
  receiver.onmessage = () => {
    tasksAwaited.shift()?.();
    if (tasksAwaited.length > 0) {
      return;
    }
    if (channel.receiver.unref) {
      channel.receiver.unref();
    } else {
      channel.receiver.close();
      taskChannel = void 0;
    }
  };
  return channel;
}
function nextTask() {
  return new Promise((resolve8) => {
    if (typeof MessageChannel !== "function") {
      if (typeof setImmediate === "function") {
        setImmediate(resolve8);
      } else {
        setTimeout(resolve8, 0);
      }
      return;
    }
    taskChannel ??= openTaskChannel();
    if (tasksAwaited.push(resolve8) === 1) {
      taskChannel.receiver.ref?.();
    }
    taskChannel.sender.postMessage(void 0);
  });
}
function rejectedPromise(error2) {
  const promise = Promise.reject(error2);
  promise.catch(() => {
  });
  return promise;
}
function errorDetails(error2) {
  if (error2 instanceof Error) {
    return error2.message;
  }
  if (typeof error2 === "object" && error2 != null && "message" in error2 && typeof error2.message === "string") {
    return error2.message;
  }
  return void 0;
}
function isZodError(error2) {
  return typeof error2 === "object" && error2 !== null && "name" in error2 && error2.name === "ZodError" && "issues" in error2 && Array.isArray(error2.issues) && "format" in error2 && typeof error2.format === "function";
}
function describeInvalidMessage(message) {
  if (Array.isArray(message)) {
    return { type: "array" };
  }
  if (isRecord(message)) {
    return { type: "object", keys: Object.keys(message) };
  }
  return { type: message === null ? "null" : typeof message };
}
function errorToResult(error2) {
  if (error2 instanceof RequestError) {
    return error2.toResult();
  }
  if (isZodError(error2)) {
    return RequestError.invalidParams(error2.format()).toResult();
  }
  const details = errorDetails(error2);
  try {
    return RequestError.internalError(details ? JSON.parse(details) : {}).toResult();
  } catch {
    return RequestError.internalError({ details }).toResult();
  }
}
function requestCancelledError(reason) {
  if (reason instanceof RequestError && reason.code === -32800) {
    return reason;
  }
  return RequestError.requestCancelled(reason);
}
function errorToRequestResult(error2, signal) {
  const requestCancelled = abortErrorToRequestCancelled(error2, signal);
  return requestCancelled ? requestCancelled.toResult() : errorToResult(error2);
}
function abortErrorToRequestCancelled(error2, signal) {
  if (!signal.aborted || !isAbortError(error2)) {
    return void 0;
  }
  return requestCancelledError(signal.reason);
}
function isAbortError(error2) {
  if (typeof error2 !== "object" || error2 === null) {
    return false;
  }
  const maybeAbortError = error2;
  return maybeAbortError.name === "AbortError" || maybeAbortError.code === "ABORT_ERR";
}
var RequestResponder = class {
  id;
  sendResult;
  signal;
  finishRequest;
  didRespond = false;
  constructor(id, sendResult, signal = new AbortController().signal, finishRequest) {
    this.id = id;
    this.sendResult = sendResult;
    this.signal = signal;
    this.finishRequest = finishRequest;
  }
  /**
   * Whether this request has already received a response.
   */
  get responded() {
    return this.didRespond;
  }
  /**
   * Sends a successful JSON-RPC response.
   */
  respond(response) {
    return this.respondWithResult({ result: response ?? null });
  }
  /**
   * Sends an error JSON-RPC response.
   */
  respondWithError(error2) {
    const errorResponse2 = error2 instanceof RequestError ? error2.toErrorResponse() : error2;
    return this.respondWithResult({ error: errorResponse2 });
  }
  /**
   * Sends a complete JSON-RPC result payload.
   */
  respondWithResult(result) {
    if (this.didRespond) {
      return rejectedPromise(new Error("JSON-RPC request already responded"));
    }
    this.didRespond = true;
    return this.sendResult(result).finally(() => {
      this.finishRequest?.();
    });
  }
};
var nullIdResponders = /* @__PURE__ */ new WeakSet();
function isV2RequestId(value) {
  return typeof value === "string" || Number.isInteger(value);
}
function respondWithNullId(responder, error2) {
  nullIdResponders.add(responder);
  return responder.respondWithError(error2);
}
var HandlerRegistration = class {
  disposeHandler;
  active = true;
  constructor(disposeHandler) {
    this.disposeHandler = disposeHandler;
  }
  /**
   * Unregisters the associated handler.
   */
  dispose() {
    if (!this.active) {
      return;
    }
    this.active = false;
    this.disposeHandler();
  }
  /**
   * Supports explicit resource management with `using`.
   */
  [Symbol.dispose]() {
    this.dispose();
  }
  /**
   * Returns this registration for call sites that intentionally keep it active.
   */
  runIndefinitely() {
    return this;
  }
};
var ConnectionContext = class {
  connection;
  constructor(connection) {
    this.connection = connection;
  }
  /**
   * Sends a request over the connection.
   */
  sendRequest(method, params, mapResponse, options) {
    return this.connection.sendRequest(method, params, mapResponse, options);
  }
  /**
   * Sends a notification over the connection.
   */
  sendNotification(method, params) {
    return this.connection.sendNotification(method, params);
  }
  /**
   * Sends a protocol-level request cancellation notification.
   */
  sendCancelRequest(requestId) {
    return this.connection.sendCancelRequest(requestId);
  }
  /**
   * Registers a handler that can be disposed independently.
   */
  addDynamicHandler(handler) {
    return this.connection.addDynamicHandler(handler);
  }
  /**
   * AbortSignal that aborts when the connection closes.
   *
   * Unless `close()` closed the connection, notifications received before it
   * closed can still reach their handlers after the signal aborts.
   */
  get signal() {
    return this.connection.signal;
  }
  /**
   * Promise that resolves when the connection closes.
   *
   * Unless `close()` closed the connection, notifications received before it
   * closed can still reach their handlers after this resolves.
   */
  get closed() {
    return this.connection.closed;
  }
};
var Connection = class {
  pendingResponses = /* @__PURE__ */ new Map();
  incomingRequests = /* @__PURE__ */ new Map();
  nextRequestId = 0;
  staticHandlers = [];
  dynamicHandlers = /* @__PURE__ */ new Set();
  fallbackHandlers = [];
  stream;
  writeQueue = Promise.resolve();
  abortController = new AbortController();
  closedPromise;
  retryQueue = [];
  context = new ConnectionContext(this);
  receiveReader;
  // Whether `close()` closed the connection. Otherwise the peer ended its
  // stream, or reading or writing failed, and the notifications received
  // before then are still dispatched: the peer sent them before it went away.
  closedLocally = false;
  constructor(requestHandlerOrStream, notificationHandlerOrHandlers, streamOrOptions, options) {
    if (typeof requestHandlerOrStream === "function") {
      const requestHandler = requestHandlerOrStream;
      const notificationHandler = notificationHandlerOrHandlers;
      const stream3 = streamOrOptions;
      this.initialize(stream3, [
        ...options?.handlers ?? [],
        this.legacyHandler(requestHandler, notificationHandler)
      ], options);
      return;
    }
    const stream2 = requestHandlerOrStream;
    const handlers2 = notificationHandlerOrHandlers;
    const connectionOptions = streamOrOptions;
    this.initialize(stream2, [...connectionOptions?.handlers ?? [], ...handlers2], connectionOptions);
  }
  /**
   * Creates a builder for configuring a handler-based connection.
   */
  static builder() {
    return new ConnectionBuilder();
  }
  /**
   * Runs an operation while the connection is open, then closes the connection.
   *
   * If the stream closes before `op` settles, the returned promise rejects with
   * the connection close reason.
   */
  runUntil(op) {
    let opSettled = false;
    const opPromise = Promise.resolve().then(() => op(this.context)).finally(() => {
      opSettled = true;
    });
    const closedPromise = this.closed.then(() => {
      if (opSettled) {
        return new Promise(() => {
        });
      }
      throw this.closedReason();
    });
    return Promise.race([opPromise, closedPromise]).finally(() => {
      opSettled = true;
      this.close();
    });
  }
  /**
   * Adds a handler after the connection has started.
   *
   * Any messages queued with `Handled.no(message, true)` are retried after the
   * handler is added.
   */
  addDynamicHandler(handler) {
    this.dynamicHandlers.add(handler);
    if (this.retryQueue.length > 0) {
      for (const message of this.retryQueue.splice(0)) {
        void this.processIncomingMessage(message).catch((error2) => this.shutdown(error2));
      }
    }
    return new HandlerRegistration(() => {
      this.dynamicHandlers.delete(handler);
    });
  }
  /**
   * AbortSignal that aborts when the connection closes.
   *
   * Unless `close()` closed the connection, notifications received before it
   * closed can still reach their handlers after the signal aborts.
   */
  get signal() {
    return this.abortController.signal;
  }
  /**
   * Promise that resolves when the connection closes.
   *
   * Unless `close()` closed the connection, notifications received before it
   * closed can still reach their handlers after this resolves.
   */
  get closed() {
    return this.closedPromise;
  }
  /** @internal */
  getContext() {
    return this.context;
  }
  /**
   * Sends a JSON-RPC request.
   *
   * `mapResponse` can convert the raw result before the returned promise
   * resolves.
   */
  sendRequest(method, params, mapResponse, options = {}) {
    if (this.abortController.signal.aborted) {
      return rejectedPromise(this.closedReason());
    }
    const request = this.prepareRequest(method, params, mapResponse, options);
    const requestSent = this.sendMessage(request.message);
    void requestSent.catch(() => {
    });
    if (options.cancellationSignal?.aborted) {
      request.cancel();
    }
    return request.response;
  }
  /**
   * Sends a protocol-level request cancellation notification.
   */
  sendCancelRequest(requestId) {
    return this.sendNotification(CANCEL_REQUEST_METHOD, { requestId });
  }
  /**
   * Sends a JSON-RPC notification.
   */
  sendNotification(method, params) {
    if (this.abortController.signal.aborted) {
      return rejectedPromise(this.closedReason());
    }
    return this.sendMessage({ jsonrpc: "2.0", method, params });
  }
  prepareRequest(method, params, mapResponse, options = {}) {
    const id = this.nextRequestId++;
    let cancel = () => {
    };
    const response = new Promise((resolve8, reject) => {
      const pendingResponse = {
        resolve: (value) => {
          try {
            resolve8(mapResponse ? mapResponse(value) : value);
          } catch (error2) {
            reject(error2);
          }
        },
        reject
      };
      cancel = () => {
        if (pendingResponse.cancellationSent) {
          return;
        }
        pendingResponse.cancellationSent = true;
        pendingResponse.cleanup?.();
        void this.sendCancelRequest(id).catch(() => {
        });
        if (options.stopWaitingOnCancel) {
          pendingResponse.abandoned = true;
          reject(requestCancelledError(options.cancellationSignal?.reason));
        }
      };
      options.cancellationSignal?.addEventListener("abort", cancel, {
        once: true
      });
      pendingResponse.cleanup = () => {
        options.cancellationSignal?.removeEventListener("abort", cancel);
      };
      this.pendingResponses.set(id, pendingResponse);
    });
    response.catch(() => {
    });
    return {
      message: { jsonrpc: "2.0", id, method, params },
      response,
      cancel: () => cancel()
    };
  }
  /**
   * Closes the connection and rejects pending requests. Messages received but
   * not yet dispatched are dropped. Does nothing once the connection is closed.
   */
  close(error2) {
    if (this.abortController.signal.aborted) {
      return;
    }
    this.closedLocally = true;
    this.shutdown(error2);
  }
  /**
   * Closes the connection because its peer closed, as when the peer ends its
   * stream: notifications already received are still dispatched.
   *
   * @internal
   */
  closeFromPeer(error2) {
    this.shutdown(error2);
  }
  shutdown(error2) {
    if (this.abortController.signal.aborted) {
      return;
    }
    const closeError = error2 ?? new Error("ACP connection closed");
    this.abortController.abort(closeError);
    for (const pendingResponse of this.pendingResponses.values()) {
      pendingResponse.cleanup?.();
      pendingResponse.reject(closeError);
    }
    this.pendingResponses.clear();
    for (const controller of this.incomingRequests.values()) {
      controller.abort(closeError);
    }
    this.incomingRequests.clear();
    void this.receiveReader?.cancel(closeError).catch(() => {
    });
  }
  initialize(stream2, handlers2, options) {
    this.stream = stream2;
    this.staticHandlers = handlers2;
    this.fallbackHandlers = [...options?.fallbackHandlers ?? []];
    this.closedPromise = new Promise((resolve8) => {
      this.abortController.signal.addEventListener("abort", () => resolve8());
    });
    void nextTask();
    void this.receive();
  }
  legacyHandler(requestHandler, notificationHandler) {
    return {
      handleMessage: async (message, cx) => {
        if (message.kind === "request") {
          const result = await requestHandler(message.method, message.params, cx);
          await message.responder.respond(result);
        } else {
          await notificationHandler(message.method, message.params, cx);
        }
        return Handled.yes();
      }
    };
  }
  async receive() {
    let closeError = void 0;
    try {
      const reader = this.stream.readable.getReader();
      this.receiveReader = reader;
      try {
        while (!this.abortController.signal.aborted) {
          const { value: message, done } = await reader.read();
          if (this.abortController.signal.aborted) {
            break;
          }
          if (done) {
            break;
          }
          this.receiveUnvalidatedMessage(message);
          await nextTask();
        }
      } finally {
        if (this.receiveReader === reader) {
          this.receiveReader = void 0;
        }
        reader.releaseLock();
      }
    } catch (error2) {
      closeError = error2;
    } finally {
      this.shutdown(closeError);
    }
  }
  receiveUnvalidatedMessage(message) {
    if (Array.isArray(message)) {
      void this.sendMessage(protocolErrorResponse(RequestError.invalidRequest(void 0, "JSON-RPC batches are not supported"))).catch(() => {
      });
      return;
    }
    if (!isRequestMessage(message) && !isNotificationMessage(message) && !isResponseShapedMessage(message)) {
      void this.sendMessage(protocolErrorResponse(RequestError.invalidRequest(message))).catch(() => {
      });
      return;
    }
    this.receiveMessage(message);
  }
  receiveMessage(message) {
    if (this.abortController.signal.aborted) {
      return Promise.resolve();
    }
    if (!isRecord(message)) {
      console.error("Invalid message", describeInvalidMessage(message));
      return Promise.resolve();
    }
    if ("method" in message) {
      if (!("id" in message)) {
        this.handleProtocolNotification(message);
      }
      return this.processIncomingMessage(this.toIncomingMessage(message)).catch((error2) => this.shutdown(error2));
    } else if ("id" in message) {
      this.handleResponse(message);
    } else {
      console.error("Invalid message", describeInvalidMessage(message));
    }
    return Promise.resolve();
  }
  // Once the connection is closed, a request can no longer be answered, so
  // only notifications are still dispatched, unless `close()` closed it.
  dispatchStopped(message) {
    return this.abortController.signal.aborted && (this.closedLocally || message.kind === "request");
  }
  async processIncomingMessage(message) {
    if (this.dispatchStopped(message)) {
      return;
    }
    let current = message;
    let retry = false;
    try {
      for (const handler of [
        ...this.staticHandlers,
        ...this.dynamicHandlers.values(),
        ...this.fallbackHandlers
      ]) {
        if (this.dispatchStopped(current)) {
          return;
        }
        const result = await handler.handleMessage(current, this.context) ?? {
          handled: true
        };
        if (result.handled) {
          return;
        }
        current = result.message ?? current;
        retry = retry || Boolean(result.retry);
      }
      if (retry) {
        this.retryQueue.push(current);
      } else if (current.kind === "request") {
        await current.responder.respondWithError(RequestError.methodNotFound(current.method));
      }
    } catch (error2) {
      if (this.dispatchStopped(current)) {
        return;
      }
      if (current.kind === "request" && !current.responder.responded) {
        await current.responder.respondWithResult(errorToRequestResult(error2, current.responder.signal));
      } else {
        const response = errorToResult(error2);
        if ("error" in response) {
          console.error("Error handling notification", {
            method: message.method,
            code: response.error.code,
            message: response.error.message
          });
        }
      }
    }
  }
  toIncomingMessage(message) {
    if ("id" in message) {
      const abortController = new AbortController();
      this.incomingRequests.set(message.id, abortController);
      const finishRequest = () => {
        if (this.incomingRequests.get(message.id) === abortController) {
          this.incomingRequests.delete(message.id);
        }
      };
      const responder = new RequestResponder(message.id, (result) => {
        const response = {
          jsonrpc: "2.0",
          id: nullIdResponders.has(responder) ? null : message.id,
          ...result
        };
        return this.sendMessage(response);
      }, abortController.signal, finishRequest);
      return {
        kind: "request",
        method: message.method,
        params: message.params,
        raw: message,
        signal: abortController.signal,
        responder
      };
    }
    return {
      kind: "notification",
      method: message.method,
      params: message.params,
      raw: message
    };
  }
  handleResponse(response) {
    const pendingResponse = this.pendingResponses.get(response.id);
    if (pendingResponse) {
      this.pendingResponses.delete(response.id);
      pendingResponse.cleanup?.();
      if (pendingResponse.abandoned) {
        return;
      }
      if (!isResponseMessage(response)) {
        pendingResponse.reject(RequestError.invalidRequest(response));
      } else if ("result" in response) {
        pendingResponse.resolve(response.result);
      } else {
        const { code, message, data } = response.error;
        pendingResponse.reject(new RequestError(code, message, data));
      }
    } else {
      console.error("Got response to unknown request", response.id);
    }
  }
  handleProtocolNotification(message) {
    if (message.method !== CANCEL_REQUEST_METHOD) {
      return;
    }
    const requestId = cancelRequestId(message.params);
    if (requestId === void 0) {
      return;
    }
    const controller = this.incomingRequests.get(requestId);
    if (!controller || controller.signal.aborted) {
      return;
    }
    controller.abort(RequestError.requestCancelled({ requestId }));
  }
  closedReason() {
    return this.abortController.signal.reason ?? new Error("ACP connection closed");
  }
  async sendMessage(message) {
    if (this.abortController.signal.aborted) {
      return rejectedPromise(this.closedReason());
    }
    this.writeQueue = this.writeQueue.then(async () => {
      if (this.abortController.signal.aborted) {
        throw this.closedReason();
      }
      const writer = this.stream.writable.getWriter();
      try {
        await writer.write(message);
      } finally {
        writer.releaseLock();
      }
    }).catch((error2) => {
      this.shutdown(error2);
      throw error2;
    });
    return this.writeQueue;
  }
};
var ConnectionBuilder = class {
  handlers = [];
  fallbackHandlers = [];
  connectionName;
  /**
   * Sets a diagnostic name used by handlers created from this builder.
   */
  name(name) {
    this.connectionName = name;
    return this;
  }
  /**
   * Adds a raw JSON-RPC handler to the handler chain.
   */
  withHandler(handler) {
    this.handlers.push(handler);
    return this;
  }
  /**
   * Adds a fallback after static and dynamic handlers. Each connection snapshots
   * this registration alongside the builder's other handlers.
   */
  withFallbackHandler(handler) {
    this.fallbackHandlers.push(handler);
    return this;
  }
  /**
   * Adds a handler that can inspect every incoming request or notification.
   *
   * Observer callbacks that return void pass the message through to later
   * handlers. Return `Handled.yes()` to stop dispatch explicitly.
   */
  onReceiveMessage(handler) {
    return this.withHandler({
      handleMessage: async (message, cx) => await handler(message, cx) ?? Handled.no(message),
      describe: () => this.connectionName ?? "onReceiveMessage"
    });
  }
  /**
   * Adds a typed request handler for one method.
   */
  onReceiveRequest(method, parse2, handler) {
    return this.withHandler({
      handleMessage: async (message, cx) => {
        if (message.kind !== "request" || message.method !== method) {
          return Handled.no(message);
        }
        const request = parse2(message.params);
        return await handler(request, message.responder, cx) ?? Handled.yes();
      },
      describe: () => `${this.connectionName ?? "request"}:${method}`
    });
  }
  /**
   * Adds a typed notification handler for one method.
   */
  onReceiveNotification(method, parse2, handler) {
    return this.withHandler({
      handleMessage: async (message, cx) => {
        if (message.kind !== "notification" || message.method !== method) {
          return Handled.no(message);
        }
        const notification = parse2(message.params);
        return await handler(notification, cx) ?? Handled.yes();
      },
      describe: () => `${this.connectionName ?? "notification"}:${method}`
    });
  }
  /**
   * Connects the configured handlers to a stream.
   */
  connect(stream2, options) {
    return new Connection(stream2, this.handlers, {
      ...options,
      fallbackHandlers: [
        ...options?.fallbackHandlers ?? [],
        ...this.fallbackHandlers
      ]
    });
  }
  /**
   * Connects to a stream for the lifetime of `op`, then closes the connection.
   */
  connectWith(stream2, op, options) {
    return this.connect(stream2, options).runUntil(op);
  }
};
var RequestError = class _RequestError extends Error {
  code;
  /**
   * Additional JSON-RPC error data.
   */
  data;
  constructor(code, message, data) {
    super(message);
    this.code = code;
    this.name = "RequestError";
    this.data = data;
  }
  /**
   * Invalid JSON was received by the server. An error occurred on the server while parsing the JSON text.
   */
  static parseError(data, additionalMessage) {
    return new _RequestError(-32700, `Parse error${additionalMessage ? `: ${additionalMessage}` : ""}`, data);
  }
  /**
   * The JSON sent is not a valid Request object.
   */
  static invalidRequest(data, additionalMessage) {
    return new _RequestError(-32600, `Invalid request${additionalMessage ? `: ${additionalMessage}` : ""}`, data);
  }
  /**
   * The method does not exist / is not available.
   */
  static methodNotFound(method) {
    return new _RequestError(-32601, `"Method not found": ${method}`, {
      method
    });
  }
  /**
   * Invalid method parameter(s).
   */
  static invalidParams(data, additionalMessage) {
    return new _RequestError(-32602, `Invalid params${additionalMessage ? `: ${additionalMessage}` : ""}`, data);
  }
  /**
   * Internal JSON-RPC error.
   */
  static internalError(data, additionalMessage) {
    return new _RequestError(-32603, `Internal error${additionalMessage ? `: ${additionalMessage}` : ""}`, data);
  }
  /**
   * Execution of the request was aborted.
   */
  static requestCancelled(data, additionalMessage) {
    return new _RequestError(-32800, `Request cancelled${additionalMessage ? `: ${additionalMessage}` : ""}`, data);
  }
  /**
   * Authentication required.
   */
  static authRequired(data, additionalMessage) {
    return new _RequestError(-32e3, `Authentication required${additionalMessage ? `: ${additionalMessage}` : ""}`, data);
  }
  /**
   * A referenced resource, such as a session or file, does not exist.
   *
   * For an unknown or inactive session, prefer
   * {@link RequestError.sessionNotFound}, which sets `data.sessionId` as the
   * protocol expects.
   */
  static resourceNotFound(uri) {
    return new _RequestError(-32002, `Resource not found${uri ? `: ${uri}` : ""}`, uri && { uri });
  }
  /**
   * The session named by a session-scoped request does not exist or is not
   * active on this connection.
   *
   * Produces a `-32002` (Resource not found) error with `data.sessionId` set
   * to the requested session ID.
   */
  static sessionNotFound(sessionId) {
    return new _RequestError(-32002, "Resource not found", {
      sessionId
    });
  }
  /**
   * No supported protocol version is at or below the requested version.
   *
   * Produces a `-32022` error whose data lists the `requested` version and the
   * `supported` versions.
   */
  static unsupportedProtocolVersion(requested, supported) {
    return new _RequestError(-32022, "Unsupported protocol version", {
      requested,
      supported: [...supported]
    });
  }
  /**
   * Converts this error to a JSON-RPC result object.
   */
  toResult() {
    return {
      error: {
        code: this.code,
        message: this.message,
        data: this.data
      }
    };
  }
  /**
   * Converts this error to a JSON-RPC error response payload.
   */
  toErrorResponse() {
    return {
      code: this.code,
      message: this.message,
      data: this.data
    };
  }
};
function protocolErrorResponse(error2) {
  return {
    jsonrpc: "2.0",
    id: null,
    error: error2.toErrorResponse()
  };
}

// node_modules/@agentclientprotocol/sdk/dist/core/stream-limits.js
var DEFAULT_MAX_MESSAGE_BYTES = 32 * 1024 * 1024;
var MessageTooLargeError = class extends Error {
  maxMessageBytes;
  constructor(maxMessageBytes) {
    super(`Incoming ACP data exceeds the configured ${maxMessageBytes} byte limit`);
    this.maxMessageBytes = maxMessageBytes;
    this.name = "MessageTooLargeError";
  }
};
function resolveMaxMessageBytes(value) {
  const maxMessageBytes = value ?? DEFAULT_MAX_MESSAGE_BYTES;
  if (!Number.isSafeInteger(maxMessageBytes) || maxMessageBytes <= 0) {
    throw new RangeError("maxMessageBytes must be a positive safe integer");
  }
  return maxMessageBytes;
}
var MessageBuffer = class {
  #buffer = new Uint8Array(0);
  #length = 0;
  #maxMessageBytes;
  constructor(maxMessageBytes) {
    this.#maxMessageBytes = resolveMaxMessageBytes(maxMessageBytes);
  }
  get byteLength() {
    return this.#length;
  }
  get lastByte() {
    return this.#buffer[this.#length - 1];
  }
  #checkAppend(byteLength) {
    if (byteLength > this.#maxMessageBytes - this.#length) {
      this.clear();
      throw new MessageTooLargeError(this.#maxMessageBytes);
    }
  }
  append(bytes) {
    this.#checkAppend(bytes.byteLength);
    const length = this.#length + bytes.byteLength;
    if (length > this.#buffer.byteLength) {
      const capacity = Math.min(this.#maxMessageBytes, Math.max(length, this.#buffer.byteLength * 2, 1024));
      const buffer = new Uint8Array(capacity);
      buffer.set(this.#buffer.subarray(0, this.#length));
      this.#buffer = buffer;
    }
    this.#buffer.set(bytes, this.#length);
    this.#length = length;
  }
  take() {
    const bytes = this.#buffer.subarray(0, this.#length);
    this.clear();
    return bytes;
  }
  clear() {
    this.#buffer = new Uint8Array(0);
    this.#length = 0;
  }
};

// node_modules/@agentclientprotocol/sdk/dist/core/line-buffer.js
var newline = 10;
var carriageReturn = 13;
var LineBuffer = class {
  /** Bytes of the current (incomplete) line, carried across chunks. */
  #pending;
  #maxMessageBytes;
  #splitOnCarriageReturn;
  /** Whether the last line ended at a CR whose LF may start the next chunk. */
  #afterCarriageReturn = false;
  constructor(maxMessageBytes, { splitOnCarriageReturn = false } = {}) {
    this.#maxMessageBytes = resolveMaxMessageBytes(maxMessageBytes);
    this.#pending = new MessageBuffer(Math.min(Number.MAX_SAFE_INTEGER, this.#maxMessageBytes + 1));
    this.#splitOnCarriageReturn = splitOnCarriageReturn;
  }
  /**
   * Consumes a chunk, yielding each complete line without its line ending.
   */
  *push(chunk) {
    let start = 0;
    if (this.#afterCarriageReturn && chunk.byteLength > 0) {
      this.#afterCarriageReturn = false;
      if (chunk[0] === newline) {
        start = 1;
      }
    }
    let newlineIndex = chunk.indexOf(newline, start);
    let carriageReturnIndex = this.#splitOnCarriageReturn ? chunk.indexOf(carriageReturn, start) : -1;
    while (newlineIndex !== -1 || carriageReturnIndex !== -1) {
      if (carriageReturnIndex === -1 || newlineIndex !== -1 && newlineIndex < carriageReturnIndex) {
        yield this.#takeLine(chunk.subarray(start, newlineIndex));
        start = newlineIndex + 1;
        newlineIndex = chunk.indexOf(newline, start);
      } else {
        yield this.#takeLine(chunk.subarray(start, carriageReturnIndex));
        start = carriageReturnIndex + 1;
        if (start === chunk.byteLength) {
          this.#afterCarriageReturn = true;
        } else if (chunk[start] === newline) {
          start++;
          newlineIndex = chunk.indexOf(newline, start);
        }
        carriageReturnIndex = chunk.indexOf(carriageReturn, start);
      }
    }
    if (start < chunk.byteLength) {
      const tail = chunk.subarray(start);
      this.#checkLine(tail);
      this.#pending.append(tail);
    }
  }
  /**
   * Returns the trailing unterminated line and resets the buffer, or
   * undefined if no bytes are buffered.
   */
  flush() {
    this.#afterCarriageReturn = false;
    if (this.#pending.byteLength === 0) {
      return void 0;
    }
    return stripCarriageReturn(this.#pending.take());
  }
  clear() {
    this.#afterCarriageReturn = false;
    this.#pending.clear();
  }
  #takeLine(tail) {
    this.#checkLine(tail);
    if (this.#pending.byteLength === 0) {
      return stripCarriageReturn(tail);
    }
    this.#pending.append(tail);
    return stripCarriageReturn(this.#pending.take());
  }
  #checkLine(tail) {
    const lastByte = tail.byteLength > 0 ? tail[tail.byteLength - 1] : this.#pending.lastByte;
    const byteLength = this.#pending.byteLength + tail.byteLength - (lastByte === carriageReturn ? 1 : 0);
    if (byteLength > this.#maxMessageBytes) {
      this.clear();
      throw new MessageTooLargeError(this.#maxMessageBytes);
    }
  }
};
function stripCarriageReturn(line) {
  return line[line.byteLength - 1] === carriageReturn ? line.subarray(0, -1) : line;
}

// node_modules/@agentclientprotocol/sdk/dist/core/stream.js
function failureAfterQueued() {
  let waiting;
  return {
    fail(controller, error2) {
      if (waiting) {
        return;
      }
      if ((controller.desiredSize ?? 1) > 0) {
        controller.error(error2);
      } else {
        waiting = { error: error2 };
      }
    },
    pull(controller) {
      if (waiting) {
        controller.error(waiting.error);
      }
    }
  };
}
function ndJsonStream(output2, input2, options = {}) {
  const maxMessageBytes = resolveMaxMessageBytes(options.maxMessageBytes);
  const textEncoder = new TextEncoder();
  const textDecoder = new TextDecoder();
  let cancelled = false;
  let inputReader;
  let outputWrite = Promise.resolve();
  const failure = failureAfterQueued();
  const writeJson = (message) => {
    const content = JSON.stringify(message) + "\n";
    const write = outputWrite.then(async () => {
      const writer = output2.getWriter();
      try {
        await writer.write(textEncoder.encode(content));
      } finally {
        writer.releaseLock();
      }
    });
    outputWrite = write.catch(() => {
    });
    return write;
  };
  const readable = new ReadableStream({
    async start(controller) {
      const lines = new LineBuffer(maxMessageBytes);
      const enqueueLine = async (lineBytes) => {
        const trimmedLine = textDecoder.decode(lineBytes).trim();
        if (!trimmedLine) {
          return;
        }
        let message;
        try {
          message = JSON.parse(trimmedLine);
        } catch {
          await writeJson(protocolErrorResponse(RequestError.parseError()));
          return;
        }
        if (Array.isArray(message)) {
          await writeJson(protocolErrorResponse(RequestError.invalidRequest(void 0, "JSON-RPC batches are not supported")));
        } else if (isRecord(message)) {
          controller.enqueue(message);
        } else {
          await writeJson(protocolErrorResponse(RequestError.invalidRequest(message)));
        }
      };
      const reader = input2.getReader();
      inputReader = reader;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (cancelled) {
            return;
          }
          if (done) {
            break;
          }
          if (!value) {
            continue;
          }
          for (const line of lines.push(value)) {
            await enqueueLine(line);
            if (cancelled) {
              return;
            }
          }
        }
        if (cancelled) {
          return;
        }
        const lastLine = lines.flush();
        if (lastLine) {
          await enqueueLine(lastLine);
        }
      } catch (err) {
        if (cancelled) {
          return;
        }
        failure.fail(controller, err);
        void reader.cancel(err).catch(() => {
        });
        return;
      } finally {
        lines.clear();
        if (inputReader === reader) {
          inputReader = void 0;
        }
        reader.releaseLock();
      }
      if (cancelled) {
        return;
      }
      controller.close();
    },
    pull(controller) {
      failure.pull(controller);
    },
    cancel(reason) {
      cancelled = true;
      return inputReader?.cancel(reason);
    }
  });
  const writable = new WritableStream({
    write(message) {
      return writeJson(message);
    }
  });
  return { readable, writable };
}

// node_modules/@agentclientprotocol/sdk/dist/v1/unstable/schema/index.js
var AGENT_METHODS = {
  initialize: "initialize",
  authenticate: "authenticate",
  providers_list: "providers/list",
  providers_set: "providers/set",
  providers_disable: "providers/disable",
  session_new: "session/new",
  session_load: "session/load",
  session_set_mode: "session/set_mode",
  session_set_config_option: "session/set_config_option",
  session_prompt: "session/prompt",
  session_cancel: "session/cancel",
  mcp_message: "mcp/message",
  session_list: "session/list",
  session_delete: "session/delete",
  session_fork: "session/fork",
  session_rewind: "session/rewind",
  session_archive: "session/archive",
  session_unarchive: "session/unarchive",
  session_status: "session/status",
  session_options: "session/options",
  session_set_title: "session/set_title",
  session_resume: "session/resume",
  session_close: "session/close",
  logout: "logout",
  auth_status: "auth/status",
  quota_status: "quota/status"
};
var CLIENT_METHODS = {
  session_request_permission: "session/request_permission",
  session_update: "session/update",
  fs_write_text_file: "fs/write_text_file",
  fs_read_text_file: "fs/read_text_file",
  terminal_create: "terminal/create",
  terminal_output: "terminal/output",
  terminal_release: "terminal/release",
  terminal_wait_for_exit: "terminal/wait_for_exit",
  terminal_kill: "terminal/kill",
  mcp_message: "mcp/message",
  elicitation_create: "elicitation/create",
  elicitation_complete: "elicitation/complete",
  auth_status_update: "auth/status_update",
  quota_status_update: "quota/status_update"
};
var PROTOCOL_METHODS = {
  cancel_request: "$/cancel_request"
};
var PROTOCOL_VERSION = 1;

// node_modules/zod/v4/core/core.js
var NEVER = Object.freeze({
  status: "aborted"
});
// @__NO_SIDE_EFFECTS__
function $constructor(name, initializer3, params) {
  function init(inst, def) {
    var _a;
    Object.defineProperty(inst, "_zod", {
      value: inst._zod ?? {},
      enumerable: false
    });
    (_a = inst._zod).traits ?? (_a.traits = /* @__PURE__ */ new Set());
    inst._zod.traits.add(name);
    initializer3(inst, def);
    for (const k in _.prototype) {
      if (!(k in inst))
        Object.defineProperty(inst, k, { value: _.prototype[k].bind(inst) });
    }
    inst._zod.constr = _;
    inst._zod.def = def;
  }
  const Parent = params?.Parent ?? Object;
  class Definition extends Parent {
  }
  Object.defineProperty(Definition, "name", { value: name });
  function _(def) {
    var _a;
    const inst = params?.Parent ? new Definition() : this;
    init(inst, def);
    (_a = inst._zod).deferred ?? (_a.deferred = []);
    for (const fn of inst._zod.deferred) {
      fn();
    }
    return inst;
  }
  Object.defineProperty(_, "init", { value: init });
  Object.defineProperty(_, Symbol.hasInstance, {
    value: (inst) => {
      if (params?.Parent && inst instanceof params.Parent)
        return true;
      return inst?._zod?.traits?.has(name);
    }
  });
  Object.defineProperty(_, "name", { value: name });
  return _;
}
var $brand = Symbol("zod_brand");
var $ZodAsyncError = class extends Error {
  constructor() {
    super(`Encountered Promise during synchronous parse. Use .parseAsync() instead.`);
  }
};
var globalConfig = {};
function config(newConfig) {
  if (newConfig)
    Object.assign(globalConfig, newConfig);
  return globalConfig;
}

// node_modules/zod/v4/core/util.js
var util_exports = {};
__export(util_exports, {
  BIGINT_FORMAT_RANGES: () => BIGINT_FORMAT_RANGES,
  Class: () => Class,
  NUMBER_FORMAT_RANGES: () => NUMBER_FORMAT_RANGES,
  aborted: () => aborted,
  allowsEval: () => allowsEval,
  assert: () => assert,
  assertEqual: () => assertEqual,
  assertIs: () => assertIs,
  assertNever: () => assertNever,
  assertNotEqual: () => assertNotEqual,
  assignProp: () => assignProp,
  cached: () => cached,
  captureStackTrace: () => captureStackTrace,
  cleanEnum: () => cleanEnum,
  cleanRegex: () => cleanRegex,
  clone: () => clone,
  createTransparentProxy: () => createTransparentProxy,
  defineLazy: () => defineLazy,
  esc: () => esc,
  escapeRegex: () => escapeRegex,
  extend: () => extend,
  finalizeIssue: () => finalizeIssue,
  floatSafeRemainder: () => floatSafeRemainder,
  getElementAtPath: () => getElementAtPath,
  getEnumValues: () => getEnumValues,
  getLengthableOrigin: () => getLengthableOrigin,
  getParsedType: () => getParsedType,
  getSizableOrigin: () => getSizableOrigin,
  isObject: () => isObject,
  isPlainObject: () => isPlainObject,
  issue: () => issue,
  joinValues: () => joinValues,
  jsonStringifyReplacer: () => jsonStringifyReplacer,
  merge: () => merge,
  normalizeParams: () => normalizeParams,
  nullish: () => nullish,
  numKeys: () => numKeys,
  omit: () => omit,
  optionalKeys: () => optionalKeys,
  partial: () => partial,
  pick: () => pick,
  prefixIssues: () => prefixIssues,
  primitiveTypes: () => primitiveTypes,
  promiseAllObject: () => promiseAllObject,
  propertyKeyTypes: () => propertyKeyTypes,
  randomString: () => randomString,
  required: () => required,
  stringifyPrimitive: () => stringifyPrimitive,
  unwrapMessage: () => unwrapMessage
});
function assertEqual(val) {
  return val;
}
function assertNotEqual(val) {
  return val;
}
function assertIs(_arg) {
}
function assertNever(_x) {
  throw new Error();
}
function assert(_) {
}
function getEnumValues(entries) {
  const numericValues = Object.values(entries).filter((v) => typeof v === "number");
  const values = Object.entries(entries).filter(([k, _]) => numericValues.indexOf(+k) === -1).map(([_, v]) => v);
  return values;
}
function joinValues(array2, separator = "|") {
  return array2.map((val) => stringifyPrimitive(val)).join(separator);
}
function jsonStringifyReplacer(_, value) {
  if (typeof value === "bigint")
    return value.toString();
  return value;
}
function cached(getter) {
  const set = false;
  return {
    get value() {
      if (!set) {
        const value = getter();
        Object.defineProperty(this, "value", { value });
        return value;
      }
      throw new Error("cached value already set");
    }
  };
}
function nullish(input2) {
  return input2 === null || input2 === void 0;
}
function cleanRegex(source) {
  const start = source.startsWith("^") ? 1 : 0;
  const end = source.endsWith("$") ? source.length - 1 : source.length;
  return source.slice(start, end);
}
function floatSafeRemainder(val, step) {
  const valDecCount = (val.toString().split(".")[1] || "").length;
  const stepDecCount = (step.toString().split(".")[1] || "").length;
  const decCount = valDecCount > stepDecCount ? valDecCount : stepDecCount;
  const valInt = Number.parseInt(val.toFixed(decCount).replace(".", ""));
  const stepInt = Number.parseInt(step.toFixed(decCount).replace(".", ""));
  return valInt % stepInt / 10 ** decCount;
}
function defineLazy(object2, key, getter) {
  const set = false;
  Object.defineProperty(object2, key, {
    get() {
      if (!set) {
        const value = getter();
        object2[key] = value;
        return value;
      }
      throw new Error("cached value already set");
    },
    set(v) {
      Object.defineProperty(object2, key, {
        value: v
        // configurable: true,
      });
    },
    configurable: true
  });
}
function assignProp(target, prop, value) {
  Object.defineProperty(target, prop, {
    value,
    writable: true,
    enumerable: true,
    configurable: true
  });
}
function getElementAtPath(obj, path) {
  if (!path)
    return obj;
  return path.reduce((acc, key) => acc?.[key], obj);
}
function promiseAllObject(promisesObj) {
  const keys = Object.keys(promisesObj);
  const promises = keys.map((key) => promisesObj[key]);
  return Promise.all(promises).then((results) => {
    const resolvedObj = {};
    for (let i = 0; i < keys.length; i++) {
      resolvedObj[keys[i]] = results[i];
    }
    return resolvedObj;
  });
}
function randomString(length = 10) {
  const chars = "abcdefghijklmnopqrstuvwxyz";
  let str = "";
  for (let i = 0; i < length; i++) {
    str += chars[Math.floor(Math.random() * chars.length)];
  }
  return str;
}
function esc(str) {
  return JSON.stringify(str);
}
var captureStackTrace = Error.captureStackTrace ? Error.captureStackTrace : (..._args) => {
};
function isObject(data) {
  return typeof data === "object" && data !== null && !Array.isArray(data);
}
var allowsEval = cached(() => {
  if (typeof navigator !== "undefined" && navigator?.userAgent?.includes("Cloudflare")) {
    return false;
  }
  try {
    const F = Function;
    new F("");
    return true;
  } catch (_) {
    return false;
  }
});
function isPlainObject(o) {
  if (isObject(o) === false)
    return false;
  const ctor = o.constructor;
  if (ctor === void 0)
    return true;
  const prot = ctor.prototype;
  if (isObject(prot) === false)
    return false;
  if (Object.prototype.hasOwnProperty.call(prot, "isPrototypeOf") === false) {
    return false;
  }
  return true;
}
function numKeys(data) {
  let keyCount = 0;
  for (const key in data) {
    if (Object.prototype.hasOwnProperty.call(data, key)) {
      keyCount++;
    }
  }
  return keyCount;
}
var getParsedType = (data) => {
  const t = typeof data;
  switch (t) {
    case "undefined":
      return "undefined";
    case "string":
      return "string";
    case "number":
      return Number.isNaN(data) ? "nan" : "number";
    case "boolean":
      return "boolean";
    case "function":
      return "function";
    case "bigint":
      return "bigint";
    case "symbol":
      return "symbol";
    case "object":
      if (Array.isArray(data)) {
        return "array";
      }
      if (data === null) {
        return "null";
      }
      if (data.then && typeof data.then === "function" && data.catch && typeof data.catch === "function") {
        return "promise";
      }
      if (typeof Map !== "undefined" && data instanceof Map) {
        return "map";
      }
      if (typeof Set !== "undefined" && data instanceof Set) {
        return "set";
      }
      if (typeof Date !== "undefined" && data instanceof Date) {
        return "date";
      }
      if (typeof File !== "undefined" && data instanceof File) {
        return "file";
      }
      return "object";
    default:
      throw new Error(`Unknown data type: ${t}`);
  }
};
var propertyKeyTypes = /* @__PURE__ */ new Set(["string", "number", "symbol"]);
var primitiveTypes = /* @__PURE__ */ new Set(["string", "number", "bigint", "boolean", "symbol", "undefined"]);
function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function clone(inst, def, params) {
  const cl = new inst._zod.constr(def ?? inst._zod.def);
  if (!def || params?.parent)
    cl._zod.parent = inst;
  return cl;
}
function normalizeParams(_params) {
  const params = _params;
  if (!params)
    return {};
  if (typeof params === "string")
    return { error: () => params };
  if (params?.message !== void 0) {
    if (params?.error !== void 0)
      throw new Error("Cannot specify both `message` and `error` params");
    params.error = params.message;
  }
  delete params.message;
  if (typeof params.error === "string")
    return { ...params, error: () => params.error };
  return params;
}
function createTransparentProxy(getter) {
  let target;
  return new Proxy({}, {
    get(_, prop, receiver) {
      target ?? (target = getter());
      return Reflect.get(target, prop, receiver);
    },
    set(_, prop, value, receiver) {
      target ?? (target = getter());
      return Reflect.set(target, prop, value, receiver);
    },
    has(_, prop) {
      target ?? (target = getter());
      return Reflect.has(target, prop);
    },
    deleteProperty(_, prop) {
      target ?? (target = getter());
      return Reflect.deleteProperty(target, prop);
    },
    ownKeys(_) {
      target ?? (target = getter());
      return Reflect.ownKeys(target);
    },
    getOwnPropertyDescriptor(_, prop) {
      target ?? (target = getter());
      return Reflect.getOwnPropertyDescriptor(target, prop);
    },
    defineProperty(_, prop, descriptor) {
      target ?? (target = getter());
      return Reflect.defineProperty(target, prop, descriptor);
    }
  });
}
function stringifyPrimitive(value) {
  if (typeof value === "bigint")
    return value.toString() + "n";
  if (typeof value === "string")
    return `"${value}"`;
  return `${value}`;
}
function optionalKeys(shape) {
  return Object.keys(shape).filter((k) => {
    return shape[k]._zod.optin === "optional" && shape[k]._zod.optout === "optional";
  });
}
var NUMBER_FORMAT_RANGES = {
  safeint: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
  int32: [-2147483648, 2147483647],
  uint32: [0, 4294967295],
  float32: [-34028234663852886e22, 34028234663852886e22],
  float64: [-Number.MAX_VALUE, Number.MAX_VALUE]
};
var BIGINT_FORMAT_RANGES = {
  int64: [/* @__PURE__ */ BigInt("-9223372036854775808"), /* @__PURE__ */ BigInt("9223372036854775807")],
  uint64: [/* @__PURE__ */ BigInt(0), /* @__PURE__ */ BigInt("18446744073709551615")]
};
function pick(schema, mask) {
  const newShape = {};
  const currDef = schema._zod.def;
  for (const key in mask) {
    if (!(key in currDef.shape)) {
      throw new Error(`Unrecognized key: "${key}"`);
    }
    if (!mask[key])
      continue;
    newShape[key] = currDef.shape[key];
  }
  return clone(schema, {
    ...schema._zod.def,
    shape: newShape,
    checks: []
  });
}
function omit(schema, mask) {
  const newShape = { ...schema._zod.def.shape };
  const currDef = schema._zod.def;
  for (const key in mask) {
    if (!(key in currDef.shape)) {
      throw new Error(`Unrecognized key: "${key}"`);
    }
    if (!mask[key])
      continue;
    delete newShape[key];
  }
  return clone(schema, {
    ...schema._zod.def,
    shape: newShape,
    checks: []
  });
}
function extend(schema, shape) {
  if (!isPlainObject(shape)) {
    throw new Error("Invalid input to extend: expected a plain object");
  }
  const def = {
    ...schema._zod.def,
    get shape() {
      const _shape = { ...schema._zod.def.shape, ...shape };
      assignProp(this, "shape", _shape);
      return _shape;
    },
    checks: []
    // delete existing checks
  };
  return clone(schema, def);
}
function merge(a, b) {
  return clone(a, {
    ...a._zod.def,
    get shape() {
      const _shape = { ...a._zod.def.shape, ...b._zod.def.shape };
      assignProp(this, "shape", _shape);
      return _shape;
    },
    catchall: b._zod.def.catchall,
    checks: []
    // delete existing checks
  });
}
function partial(Class2, schema, mask) {
  const oldShape = schema._zod.def.shape;
  const shape = { ...oldShape };
  if (mask) {
    for (const key in mask) {
      if (!(key in oldShape)) {
        throw new Error(`Unrecognized key: "${key}"`);
      }
      if (!mask[key])
        continue;
      shape[key] = Class2 ? new Class2({
        type: "optional",
        innerType: oldShape[key]
      }) : oldShape[key];
    }
  } else {
    for (const key in oldShape) {
      shape[key] = Class2 ? new Class2({
        type: "optional",
        innerType: oldShape[key]
      }) : oldShape[key];
    }
  }
  return clone(schema, {
    ...schema._zod.def,
    shape,
    checks: []
  });
}
function required(Class2, schema, mask) {
  const oldShape = schema._zod.def.shape;
  const shape = { ...oldShape };
  if (mask) {
    for (const key in mask) {
      if (!(key in shape)) {
        throw new Error(`Unrecognized key: "${key}"`);
      }
      if (!mask[key])
        continue;
      shape[key] = new Class2({
        type: "nonoptional",
        innerType: oldShape[key]
      });
    }
  } else {
    for (const key in oldShape) {
      shape[key] = new Class2({
        type: "nonoptional",
        innerType: oldShape[key]
      });
    }
  }
  return clone(schema, {
    ...schema._zod.def,
    shape,
    // optional: [],
    checks: []
  });
}
function aborted(x, startIndex = 0) {
  for (let i = startIndex; i < x.issues.length; i++) {
    if (x.issues[i]?.continue !== true)
      return true;
  }
  return false;
}
function prefixIssues(path, issues) {
  return issues.map((iss) => {
    var _a;
    (_a = iss).path ?? (_a.path = []);
    iss.path.unshift(path);
    return iss;
  });
}
function unwrapMessage(message) {
  return typeof message === "string" ? message : message?.message;
}
function finalizeIssue(iss, ctx, config2) {
  const full = { ...iss, path: iss.path ?? [] };
  if (!iss.message) {
    const message = unwrapMessage(iss.inst?._zod.def?.error?.(iss)) ?? unwrapMessage(ctx?.error?.(iss)) ?? unwrapMessage(config2.customError?.(iss)) ?? unwrapMessage(config2.localeError?.(iss)) ?? "Invalid input";
    full.message = message;
  }
  delete full.inst;
  delete full.continue;
  if (!ctx?.reportInput) {
    delete full.input;
  }
  return full;
}
function getSizableOrigin(input2) {
  if (input2 instanceof Set)
    return "set";
  if (input2 instanceof Map)
    return "map";
  if (input2 instanceof File)
    return "file";
  return "unknown";
}
function getLengthableOrigin(input2) {
  if (Array.isArray(input2))
    return "array";
  if (typeof input2 === "string")
    return "string";
  return "unknown";
}
function issue(...args) {
  const [iss, input2, inst] = args;
  if (typeof iss === "string") {
    return {
      message: iss,
      code: "custom",
      input: input2,
      inst
    };
  }
  return { ...iss };
}
function cleanEnum(obj) {
  return Object.entries(obj).filter(([k, _]) => {
    return Number.isNaN(Number.parseInt(k, 10));
  }).map((el) => el[1]);
}
var Class = class {
  constructor(..._args) {
  }
};

// node_modules/zod/v4/core/errors.js
var initializer = (inst, def) => {
  inst.name = "$ZodError";
  Object.defineProperty(inst, "_zod", {
    value: inst._zod,
    enumerable: false
  });
  Object.defineProperty(inst, "issues", {
    value: def,
    enumerable: false
  });
  Object.defineProperty(inst, "message", {
    get() {
      return JSON.stringify(def, jsonStringifyReplacer, 2);
    },
    enumerable: true
    // configurable: false,
  });
  Object.defineProperty(inst, "toString", {
    value: () => inst.message,
    enumerable: false
  });
};
var $ZodError = $constructor("$ZodError", initializer);
var $ZodRealError = $constructor("$ZodError", initializer, { Parent: Error });
function flattenError(error2, mapper = (issue2) => issue2.message) {
  const fieldErrors = {};
  const formErrors = [];
  for (const sub of error2.issues) {
    if (sub.path.length > 0) {
      fieldErrors[sub.path[0]] = fieldErrors[sub.path[0]] || [];
      fieldErrors[sub.path[0]].push(mapper(sub));
    } else {
      formErrors.push(mapper(sub));
    }
  }
  return { formErrors, fieldErrors };
}
function formatError(error2, _mapper) {
  const mapper = _mapper || function(issue2) {
    return issue2.message;
  };
  const fieldErrors = { _errors: [] };
  const processError = (error3) => {
    for (const issue2 of error3.issues) {
      if (issue2.code === "invalid_union" && issue2.errors.length) {
        issue2.errors.map((issues) => processError({ issues }));
      } else if (issue2.code === "invalid_key") {
        processError({ issues: issue2.issues });
      } else if (issue2.code === "invalid_element") {
        processError({ issues: issue2.issues });
      } else if (issue2.path.length === 0) {
        fieldErrors._errors.push(mapper(issue2));
      } else {
        let curr = fieldErrors;
        let i = 0;
        while (i < issue2.path.length) {
          const el = issue2.path[i];
          const terminal = i === issue2.path.length - 1;
          if (!terminal) {
            curr[el] = curr[el] || { _errors: [] };
          } else {
            curr[el] = curr[el] || { _errors: [] };
            curr[el]._errors.push(mapper(issue2));
          }
          curr = curr[el];
          i++;
        }
      }
    }
  };
  processError(error2);
  return fieldErrors;
}

// node_modules/zod/v4/core/parse.js
var _parse = (_Err) => (schema, value, _ctx, _params) => {
  const ctx = _ctx ? Object.assign(_ctx, { async: false }) : { async: false };
  const result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise) {
    throw new $ZodAsyncError();
  }
  if (result.issues.length) {
    const e = new (_params?.Err ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
    captureStackTrace(e, _params?.callee);
    throw e;
  }
  return result.value;
};
var _parseAsync = (_Err) => async (schema, value, _ctx, params) => {
  const ctx = _ctx ? Object.assign(_ctx, { async: true }) : { async: true };
  let result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise)
    result = await result;
  if (result.issues.length) {
    const e = new (params?.Err ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
    captureStackTrace(e, params?.callee);
    throw e;
  }
  return result.value;
};
var _safeParse = (_Err) => (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, async: false } : { async: false };
  const result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise) {
    throw new $ZodAsyncError();
  }
  return result.issues.length ? {
    success: false,
    error: new (_Err ?? $ZodError)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())))
  } : { success: true, data: result.value };
};
var safeParse = /* @__PURE__ */ _safeParse($ZodRealError);
var _safeParseAsync = (_Err) => async (schema, value, _ctx) => {
  const ctx = _ctx ? Object.assign(_ctx, { async: true }) : { async: true };
  let result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise)
    result = await result;
  return result.issues.length ? {
    success: false,
    error: new _Err(result.issues.map((iss) => finalizeIssue(iss, ctx, config())))
  } : { success: true, data: result.value };
};
var safeParseAsync = /* @__PURE__ */ _safeParseAsync($ZodRealError);

// node_modules/zod/v4/core/regexes.js
var cuid = /^[cC][^\s-]{8,}$/;
var cuid2 = /^[0-9a-z]+$/;
var ulid = /^[0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{26}$/;
var xid = /^[0-9a-vA-V]{20}$/;
var ksuid = /^[A-Za-z0-9]{27}$/;
var nanoid = /^[a-zA-Z0-9_-]{21}$/;
var duration = /^P(?:(\d+W)|(?!.*W)(?=\d|T\d)(\d+Y)?(\d+M)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+([.,]\d+)?S)?)?)$/;
var guid = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/;
var uuid = (version2) => {
  if (!version2)
    return /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000)$/;
  return new RegExp(`^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-${version2}[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12})$`);
};
var email = /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-\.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;
var _emoji = `^(\\p{Extended_Pictographic}|\\p{Emoji_Component})+$`;
function emoji() {
  return new RegExp(_emoji, "u");
}
var ipv4 = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;
var ipv6 = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|::|([0-9a-fA-F]{1,4})?::([0-9a-fA-F]{1,4}:?){0,6})$/;
var cidrv4 = /^((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\/([0-9]|[1-2][0-9]|3[0-2])$/;
var cidrv6 = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|::|([0-9a-fA-F]{1,4})?::([0-9a-fA-F]{1,4}:?){0,6})\/(12[0-8]|1[01][0-9]|[1-9]?[0-9])$/;
var base64 = /^$|^(?:[0-9a-zA-Z+/]{4})*(?:(?:[0-9a-zA-Z+/]{2}==)|(?:[0-9a-zA-Z+/]{3}=))?$/;
var base64url = /^[A-Za-z0-9_-]*$/;
var hostname = /^([a-zA-Z0-9-]+\.)*[a-zA-Z0-9-]+$/;
var e164 = /^\+(?:[0-9]){6,14}[0-9]$/;
var dateSource = `(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))`;
var date = /* @__PURE__ */ new RegExp(`^${dateSource}$`);
function timeSource(args) {
  const hhmm = `(?:[01]\\d|2[0-3]):[0-5]\\d`;
  const regex = typeof args.precision === "number" ? args.precision === -1 ? `${hhmm}` : args.precision === 0 ? `${hhmm}:[0-5]\\d` : `${hhmm}:[0-5]\\d\\.\\d{${args.precision}}` : `${hhmm}(?::[0-5]\\d(?:\\.\\d+)?)?`;
  return regex;
}
function time(args) {
  return new RegExp(`^${timeSource(args)}$`);
}
function datetime(args) {
  const time3 = timeSource({ precision: args.precision });
  const opts = ["Z"];
  if (args.local)
    opts.push("");
  if (args.offset)
    opts.push(`([+-]\\d{2}:\\d{2})`);
  const timeRegex2 = `${time3}(?:${opts.join("|")})`;
  return new RegExp(`^${dateSource}T(?:${timeRegex2})$`);
}
var string = (params) => {
  const regex = params ? `[\\s\\S]{${params?.minimum ?? 0},${params?.maximum ?? ""}}` : `[\\s\\S]*`;
  return new RegExp(`^${regex}$`);
};
var integer = /^\d+$/;
var number = /^-?\d+(?:\.\d+)?/i;
var boolean = /true|false/i;
var _null = /null/i;
var lowercase = /^[^A-Z]*$/;
var uppercase = /^[^a-z]*$/;

// node_modules/zod/v4/core/checks.js
var $ZodCheck = /* @__PURE__ */ $constructor("$ZodCheck", (inst, def) => {
  var _a;
  inst._zod ?? (inst._zod = {});
  inst._zod.def = def;
  (_a = inst._zod).onattach ?? (_a.onattach = []);
});
var numericOriginMap = {
  number: "number",
  bigint: "bigint",
  object: "date"
};
var $ZodCheckLessThan = /* @__PURE__ */ $constructor("$ZodCheckLessThan", (inst, def) => {
  $ZodCheck.init(inst, def);
  const origin = numericOriginMap[typeof def.value];
  inst._zod.onattach.push((inst2) => {
    const bag = inst2._zod.bag;
    const curr = (def.inclusive ? bag.maximum : bag.exclusiveMaximum) ?? Number.POSITIVE_INFINITY;
    if (def.value < curr) {
      if (def.inclusive)
        bag.maximum = def.value;
      else
        bag.exclusiveMaximum = def.value;
    }
  });
  inst._zod.check = (payload) => {
    if (def.inclusive ? payload.value <= def.value : payload.value < def.value) {
      return;
    }
    payload.issues.push({
      origin,
      code: "too_big",
      maximum: def.value,
      input: payload.value,
      inclusive: def.inclusive,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckGreaterThan = /* @__PURE__ */ $constructor("$ZodCheckGreaterThan", (inst, def) => {
  $ZodCheck.init(inst, def);
  const origin = numericOriginMap[typeof def.value];
  inst._zod.onattach.push((inst2) => {
    const bag = inst2._zod.bag;
    const curr = (def.inclusive ? bag.minimum : bag.exclusiveMinimum) ?? Number.NEGATIVE_INFINITY;
    if (def.value > curr) {
      if (def.inclusive)
        bag.minimum = def.value;
      else
        bag.exclusiveMinimum = def.value;
    }
  });
  inst._zod.check = (payload) => {
    if (def.inclusive ? payload.value >= def.value : payload.value > def.value) {
      return;
    }
    payload.issues.push({
      origin,
      code: "too_small",
      minimum: def.value,
      input: payload.value,
      inclusive: def.inclusive,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckMultipleOf = /* @__PURE__ */ $constructor("$ZodCheckMultipleOf", (inst, def) => {
  $ZodCheck.init(inst, def);
  inst._zod.onattach.push((inst2) => {
    var _a;
    (_a = inst2._zod.bag).multipleOf ?? (_a.multipleOf = def.value);
  });
  inst._zod.check = (payload) => {
    if (typeof payload.value !== typeof def.value)
      throw new Error("Cannot mix number and bigint in multiple_of check.");
    const isMultiple = typeof payload.value === "bigint" ? payload.value % def.value === BigInt(0) : floatSafeRemainder(payload.value, def.value) === 0;
    if (isMultiple)
      return;
    payload.issues.push({
      origin: typeof payload.value,
      code: "not_multiple_of",
      divisor: def.value,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckNumberFormat = /* @__PURE__ */ $constructor("$ZodCheckNumberFormat", (inst, def) => {
  $ZodCheck.init(inst, def);
  def.format = def.format || "float64";
  const isInt = def.format?.includes("int");
  const origin = isInt ? "int" : "number";
  const [minimum, maximum] = NUMBER_FORMAT_RANGES[def.format];
  inst._zod.onattach.push((inst2) => {
    const bag = inst2._zod.bag;
    bag.format = def.format;
    bag.minimum = minimum;
    bag.maximum = maximum;
    if (isInt)
      bag.pattern = integer;
  });
  inst._zod.check = (payload) => {
    const input2 = payload.value;
    if (isInt) {
      if (!Number.isInteger(input2)) {
        payload.issues.push({
          expected: origin,
          format: def.format,
          code: "invalid_type",
          input: input2,
          inst
        });
        return;
      }
      if (!Number.isSafeInteger(input2)) {
        if (input2 > 0) {
          payload.issues.push({
            input: input2,
            code: "too_big",
            maximum: Number.MAX_SAFE_INTEGER,
            note: "Integers must be within the safe integer range.",
            inst,
            origin,
            continue: !def.abort
          });
        } else {
          payload.issues.push({
            input: input2,
            code: "too_small",
            minimum: Number.MIN_SAFE_INTEGER,
            note: "Integers must be within the safe integer range.",
            inst,
            origin,
            continue: !def.abort
          });
        }
        return;
      }
    }
    if (input2 < minimum) {
      payload.issues.push({
        origin: "number",
        input: input2,
        code: "too_small",
        minimum,
        inclusive: true,
        inst,
        continue: !def.abort
      });
    }
    if (input2 > maximum) {
      payload.issues.push({
        origin: "number",
        input: input2,
        code: "too_big",
        maximum,
        inst
      });
    }
  };
});
var $ZodCheckMaxLength = /* @__PURE__ */ $constructor("$ZodCheckMaxLength", (inst, def) => {
  var _a;
  $ZodCheck.init(inst, def);
  (_a = inst._zod.def).when ?? (_a.when = (payload) => {
    const val = payload.value;
    return !nullish(val) && val.length !== void 0;
  });
  inst._zod.onattach.push((inst2) => {
    const curr = inst2._zod.bag.maximum ?? Number.POSITIVE_INFINITY;
    if (def.maximum < curr)
      inst2._zod.bag.maximum = def.maximum;
  });
  inst._zod.check = (payload) => {
    const input2 = payload.value;
    const length = input2.length;
    if (length <= def.maximum)
      return;
    const origin = getLengthableOrigin(input2);
    payload.issues.push({
      origin,
      code: "too_big",
      maximum: def.maximum,
      inclusive: true,
      input: input2,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckMinLength = /* @__PURE__ */ $constructor("$ZodCheckMinLength", (inst, def) => {
  var _a;
  $ZodCheck.init(inst, def);
  (_a = inst._zod.def).when ?? (_a.when = (payload) => {
    const val = payload.value;
    return !nullish(val) && val.length !== void 0;
  });
  inst._zod.onattach.push((inst2) => {
    const curr = inst2._zod.bag.minimum ?? Number.NEGATIVE_INFINITY;
    if (def.minimum > curr)
      inst2._zod.bag.minimum = def.minimum;
  });
  inst._zod.check = (payload) => {
    const input2 = payload.value;
    const length = input2.length;
    if (length >= def.minimum)
      return;
    const origin = getLengthableOrigin(input2);
    payload.issues.push({
      origin,
      code: "too_small",
      minimum: def.minimum,
      inclusive: true,
      input: input2,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckLengthEquals = /* @__PURE__ */ $constructor("$ZodCheckLengthEquals", (inst, def) => {
  var _a;
  $ZodCheck.init(inst, def);
  (_a = inst._zod.def).when ?? (_a.when = (payload) => {
    const val = payload.value;
    return !nullish(val) && val.length !== void 0;
  });
  inst._zod.onattach.push((inst2) => {
    const bag = inst2._zod.bag;
    bag.minimum = def.length;
    bag.maximum = def.length;
    bag.length = def.length;
  });
  inst._zod.check = (payload) => {
    const input2 = payload.value;
    const length = input2.length;
    if (length === def.length)
      return;
    const origin = getLengthableOrigin(input2);
    const tooBig = length > def.length;
    payload.issues.push({
      origin,
      ...tooBig ? { code: "too_big", maximum: def.length } : { code: "too_small", minimum: def.length },
      inclusive: true,
      exact: true,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckStringFormat = /* @__PURE__ */ $constructor("$ZodCheckStringFormat", (inst, def) => {
  var _a, _b;
  $ZodCheck.init(inst, def);
  inst._zod.onattach.push((inst2) => {
    const bag = inst2._zod.bag;
    bag.format = def.format;
    if (def.pattern) {
      bag.patterns ?? (bag.patterns = /* @__PURE__ */ new Set());
      bag.patterns.add(def.pattern);
    }
  });
  if (def.pattern)
    (_a = inst._zod).check ?? (_a.check = (payload) => {
      def.pattern.lastIndex = 0;
      if (def.pattern.test(payload.value))
        return;
      payload.issues.push({
        origin: "string",
        code: "invalid_format",
        format: def.format,
        input: payload.value,
        ...def.pattern ? { pattern: def.pattern.toString() } : {},
        inst,
        continue: !def.abort
      });
    });
  else
    (_b = inst._zod).check ?? (_b.check = () => {
    });
});
var $ZodCheckRegex = /* @__PURE__ */ $constructor("$ZodCheckRegex", (inst, def) => {
  $ZodCheckStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    def.pattern.lastIndex = 0;
    if (def.pattern.test(payload.value))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "regex",
      input: payload.value,
      pattern: def.pattern.toString(),
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckLowerCase = /* @__PURE__ */ $constructor("$ZodCheckLowerCase", (inst, def) => {
  def.pattern ?? (def.pattern = lowercase);
  $ZodCheckStringFormat.init(inst, def);
});
var $ZodCheckUpperCase = /* @__PURE__ */ $constructor("$ZodCheckUpperCase", (inst, def) => {
  def.pattern ?? (def.pattern = uppercase);
  $ZodCheckStringFormat.init(inst, def);
});
var $ZodCheckIncludes = /* @__PURE__ */ $constructor("$ZodCheckIncludes", (inst, def) => {
  $ZodCheck.init(inst, def);
  const escapedRegex = escapeRegex(def.includes);
  const pattern = new RegExp(typeof def.position === "number" ? `^.{${def.position}}${escapedRegex}` : escapedRegex);
  def.pattern = pattern;
  inst._zod.onattach.push((inst2) => {
    const bag = inst2._zod.bag;
    bag.patterns ?? (bag.patterns = /* @__PURE__ */ new Set());
    bag.patterns.add(pattern);
  });
  inst._zod.check = (payload) => {
    if (payload.value.includes(def.includes, def.position))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "includes",
      includes: def.includes,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckStartsWith = /* @__PURE__ */ $constructor("$ZodCheckStartsWith", (inst, def) => {
  $ZodCheck.init(inst, def);
  const pattern = new RegExp(`^${escapeRegex(def.prefix)}.*`);
  def.pattern ?? (def.pattern = pattern);
  inst._zod.onattach.push((inst2) => {
    const bag = inst2._zod.bag;
    bag.patterns ?? (bag.patterns = /* @__PURE__ */ new Set());
    bag.patterns.add(pattern);
  });
  inst._zod.check = (payload) => {
    if (payload.value.startsWith(def.prefix))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "starts_with",
      prefix: def.prefix,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckEndsWith = /* @__PURE__ */ $constructor("$ZodCheckEndsWith", (inst, def) => {
  $ZodCheck.init(inst, def);
  const pattern = new RegExp(`.*${escapeRegex(def.suffix)}$`);
  def.pattern ?? (def.pattern = pattern);
  inst._zod.onattach.push((inst2) => {
    const bag = inst2._zod.bag;
    bag.patterns ?? (bag.patterns = /* @__PURE__ */ new Set());
    bag.patterns.add(pattern);
  });
  inst._zod.check = (payload) => {
    if (payload.value.endsWith(def.suffix))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "ends_with",
      suffix: def.suffix,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckOverwrite = /* @__PURE__ */ $constructor("$ZodCheckOverwrite", (inst, def) => {
  $ZodCheck.init(inst, def);
  inst._zod.check = (payload) => {
    payload.value = def.tx(payload.value);
  };
});

// node_modules/zod/v4/core/doc.js
var Doc = class {
  constructor(args = []) {
    this.content = [];
    this.indent = 0;
    if (this)
      this.args = args;
  }
  indented(fn) {
    this.indent += 1;
    fn(this);
    this.indent -= 1;
  }
  write(arg) {
    if (typeof arg === "function") {
      arg(this, { execution: "sync" });
      arg(this, { execution: "async" });
      return;
    }
    const content = arg;
    const lines = content.split("\n").filter((x) => x);
    const minIndent = Math.min(...lines.map((x) => x.length - x.trimStart().length));
    const dedented = lines.map((x) => x.slice(minIndent)).map((x) => " ".repeat(this.indent * 2) + x);
    for (const line of dedented) {
      this.content.push(line);
    }
  }
  compile() {
    const F = Function;
    const args = this?.args;
    const content = this?.content ?? [``];
    const lines = [...content.map((x) => `  ${x}`)];
    return new F(...args, lines.join("\n"));
  }
};

// node_modules/zod/v4/core/versions.js
var version = {
  major: 4,
  minor: 0,
  patch: 0
};

// node_modules/zod/v4/core/schemas.js
var $ZodType = /* @__PURE__ */ $constructor("$ZodType", (inst, def) => {
  var _a;
  inst ?? (inst = {});
  inst._zod.def = def;
  inst._zod.bag = inst._zod.bag || {};
  inst._zod.version = version;
  const checks = [...inst._zod.def.checks ?? []];
  if (inst._zod.traits.has("$ZodCheck")) {
    checks.unshift(inst);
  }
  for (const ch of checks) {
    for (const fn of ch._zod.onattach) {
      fn(inst);
    }
  }
  if (checks.length === 0) {
    (_a = inst._zod).deferred ?? (_a.deferred = []);
    inst._zod.deferred?.push(() => {
      inst._zod.run = inst._zod.parse;
    });
  } else {
    const runChecks = (payload, checks2, ctx) => {
      let isAborted2 = aborted(payload);
      let asyncResult;
      for (const ch of checks2) {
        if (ch._zod.def.when) {
          const shouldRun = ch._zod.def.when(payload);
          if (!shouldRun)
            continue;
        } else if (isAborted2) {
          continue;
        }
        const currLen = payload.issues.length;
        const _ = ch._zod.check(payload);
        if (_ instanceof Promise && ctx?.async === false) {
          throw new $ZodAsyncError();
        }
        if (asyncResult || _ instanceof Promise) {
          asyncResult = (asyncResult ?? Promise.resolve()).then(async () => {
            await _;
            const nextLen = payload.issues.length;
            if (nextLen === currLen)
              return;
            if (!isAborted2)
              isAborted2 = aborted(payload, currLen);
          });
        } else {
          const nextLen = payload.issues.length;
          if (nextLen === currLen)
            continue;
          if (!isAborted2)
            isAborted2 = aborted(payload, currLen);
        }
      }
      if (asyncResult) {
        return asyncResult.then(() => {
          return payload;
        });
      }
      return payload;
    };
    inst._zod.run = (payload, ctx) => {
      const result = inst._zod.parse(payload, ctx);
      if (result instanceof Promise) {
        if (ctx.async === false)
          throw new $ZodAsyncError();
        return result.then((result2) => runChecks(result2, checks, ctx));
      }
      return runChecks(result, checks, ctx);
    };
  }
  inst["~standard"] = {
    validate: (value) => {
      try {
        const r = safeParse(inst, value);
        return r.success ? { value: r.data } : { issues: r.error?.issues };
      } catch (_) {
        return safeParseAsync(inst, value).then((r) => r.success ? { value: r.data } : { issues: r.error?.issues });
      }
    },
    vendor: "zod",
    version: 1
  };
});
var $ZodString = /* @__PURE__ */ $constructor("$ZodString", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.pattern = [...inst?._zod.bag?.patterns ?? []].pop() ?? string(inst._zod.bag);
  inst._zod.parse = (payload, _) => {
    if (def.coerce)
      try {
        payload.value = String(payload.value);
      } catch (_2) {
      }
    if (typeof payload.value === "string")
      return payload;
    payload.issues.push({
      expected: "string",
      code: "invalid_type",
      input: payload.value,
      inst
    });
    return payload;
  };
});
var $ZodStringFormat = /* @__PURE__ */ $constructor("$ZodStringFormat", (inst, def) => {
  $ZodCheckStringFormat.init(inst, def);
  $ZodString.init(inst, def);
});
var $ZodGUID = /* @__PURE__ */ $constructor("$ZodGUID", (inst, def) => {
  def.pattern ?? (def.pattern = guid);
  $ZodStringFormat.init(inst, def);
});
var $ZodUUID = /* @__PURE__ */ $constructor("$ZodUUID", (inst, def) => {
  if (def.version) {
    const versionMap = {
      v1: 1,
      v2: 2,
      v3: 3,
      v4: 4,
      v5: 5,
      v6: 6,
      v7: 7,
      v8: 8
    };
    const v = versionMap[def.version];
    if (v === void 0)
      throw new Error(`Invalid UUID version: "${def.version}"`);
    def.pattern ?? (def.pattern = uuid(v));
  } else
    def.pattern ?? (def.pattern = uuid());
  $ZodStringFormat.init(inst, def);
});
var $ZodEmail = /* @__PURE__ */ $constructor("$ZodEmail", (inst, def) => {
  def.pattern ?? (def.pattern = email);
  $ZodStringFormat.init(inst, def);
});
var $ZodURL = /* @__PURE__ */ $constructor("$ZodURL", (inst, def) => {
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    try {
      const orig = payload.value;
      const url2 = new URL(orig);
      const href = url2.href;
      if (def.hostname) {
        def.hostname.lastIndex = 0;
        if (!def.hostname.test(url2.hostname)) {
          payload.issues.push({
            code: "invalid_format",
            format: "url",
            note: "Invalid hostname",
            pattern: hostname.source,
            input: payload.value,
            inst,
            continue: !def.abort
          });
        }
      }
      if (def.protocol) {
        def.protocol.lastIndex = 0;
        if (!def.protocol.test(url2.protocol.endsWith(":") ? url2.protocol.slice(0, -1) : url2.protocol)) {
          payload.issues.push({
            code: "invalid_format",
            format: "url",
            note: "Invalid protocol",
            pattern: def.protocol.source,
            input: payload.value,
            inst,
            continue: !def.abort
          });
        }
      }
      if (!orig.endsWith("/") && href.endsWith("/")) {
        payload.value = href.slice(0, -1);
      } else {
        payload.value = href;
      }
      return;
    } catch (_) {
      payload.issues.push({
        code: "invalid_format",
        format: "url",
        input: payload.value,
        inst,
        continue: !def.abort
      });
    }
  };
});
var $ZodEmoji = /* @__PURE__ */ $constructor("$ZodEmoji", (inst, def) => {
  def.pattern ?? (def.pattern = emoji());
  $ZodStringFormat.init(inst, def);
});
var $ZodNanoID = /* @__PURE__ */ $constructor("$ZodNanoID", (inst, def) => {
  def.pattern ?? (def.pattern = nanoid);
  $ZodStringFormat.init(inst, def);
});
var $ZodCUID = /* @__PURE__ */ $constructor("$ZodCUID", (inst, def) => {
  def.pattern ?? (def.pattern = cuid);
  $ZodStringFormat.init(inst, def);
});
var $ZodCUID2 = /* @__PURE__ */ $constructor("$ZodCUID2", (inst, def) => {
  def.pattern ?? (def.pattern = cuid2);
  $ZodStringFormat.init(inst, def);
});
var $ZodULID = /* @__PURE__ */ $constructor("$ZodULID", (inst, def) => {
  def.pattern ?? (def.pattern = ulid);
  $ZodStringFormat.init(inst, def);
});
var $ZodXID = /* @__PURE__ */ $constructor("$ZodXID", (inst, def) => {
  def.pattern ?? (def.pattern = xid);
  $ZodStringFormat.init(inst, def);
});
var $ZodKSUID = /* @__PURE__ */ $constructor("$ZodKSUID", (inst, def) => {
  def.pattern ?? (def.pattern = ksuid);
  $ZodStringFormat.init(inst, def);
});
var $ZodISODateTime = /* @__PURE__ */ $constructor("$ZodISODateTime", (inst, def) => {
  def.pattern ?? (def.pattern = datetime(def));
  $ZodStringFormat.init(inst, def);
});
var $ZodISODate = /* @__PURE__ */ $constructor("$ZodISODate", (inst, def) => {
  def.pattern ?? (def.pattern = date);
  $ZodStringFormat.init(inst, def);
});
var $ZodISOTime = /* @__PURE__ */ $constructor("$ZodISOTime", (inst, def) => {
  def.pattern ?? (def.pattern = time(def));
  $ZodStringFormat.init(inst, def);
});
var $ZodISODuration = /* @__PURE__ */ $constructor("$ZodISODuration", (inst, def) => {
  def.pattern ?? (def.pattern = duration);
  $ZodStringFormat.init(inst, def);
});
var $ZodIPv4 = /* @__PURE__ */ $constructor("$ZodIPv4", (inst, def) => {
  def.pattern ?? (def.pattern = ipv4);
  $ZodStringFormat.init(inst, def);
  inst._zod.onattach.push((inst2) => {
    const bag = inst2._zod.bag;
    bag.format = `ipv4`;
  });
});
var $ZodIPv6 = /* @__PURE__ */ $constructor("$ZodIPv6", (inst, def) => {
  def.pattern ?? (def.pattern = ipv6);
  $ZodStringFormat.init(inst, def);
  inst._zod.onattach.push((inst2) => {
    const bag = inst2._zod.bag;
    bag.format = `ipv6`;
  });
  inst._zod.check = (payload) => {
    try {
      new URL(`http://[${payload.value}]`);
    } catch {
      payload.issues.push({
        code: "invalid_format",
        format: "ipv6",
        input: payload.value,
        inst,
        continue: !def.abort
      });
    }
  };
});
var $ZodCIDRv4 = /* @__PURE__ */ $constructor("$ZodCIDRv4", (inst, def) => {
  def.pattern ?? (def.pattern = cidrv4);
  $ZodStringFormat.init(inst, def);
});
var $ZodCIDRv6 = /* @__PURE__ */ $constructor("$ZodCIDRv6", (inst, def) => {
  def.pattern ?? (def.pattern = cidrv6);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    const [address, prefix] = payload.value.split("/");
    try {
      if (!prefix)
        throw new Error();
      const prefixNum = Number(prefix);
      if (`${prefixNum}` !== prefix)
        throw new Error();
      if (prefixNum < 0 || prefixNum > 128)
        throw new Error();
      new URL(`http://[${address}]`);
    } catch {
      payload.issues.push({
        code: "invalid_format",
        format: "cidrv6",
        input: payload.value,
        inst,
        continue: !def.abort
      });
    }
  };
});
function isValidBase64(data) {
  if (data === "")
    return true;
  if (data.length % 4 !== 0)
    return false;
  try {
    atob(data);
    return true;
  } catch {
    return false;
  }
}
var $ZodBase64 = /* @__PURE__ */ $constructor("$ZodBase64", (inst, def) => {
  def.pattern ?? (def.pattern = base64);
  $ZodStringFormat.init(inst, def);
  inst._zod.onattach.push((inst2) => {
    inst2._zod.bag.contentEncoding = "base64";
  });
  inst._zod.check = (payload) => {
    if (isValidBase64(payload.value))
      return;
    payload.issues.push({
      code: "invalid_format",
      format: "base64",
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
function isValidBase64URL(data) {
  if (!base64url.test(data))
    return false;
  const base642 = data.replace(/[-_]/g, (c) => c === "-" ? "+" : "/");
  const padded = base642.padEnd(Math.ceil(base642.length / 4) * 4, "=");
  return isValidBase64(padded);
}
var $ZodBase64URL = /* @__PURE__ */ $constructor("$ZodBase64URL", (inst, def) => {
  def.pattern ?? (def.pattern = base64url);
  $ZodStringFormat.init(inst, def);
  inst._zod.onattach.push((inst2) => {
    inst2._zod.bag.contentEncoding = "base64url";
  });
  inst._zod.check = (payload) => {
    if (isValidBase64URL(payload.value))
      return;
    payload.issues.push({
      code: "invalid_format",
      format: "base64url",
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodE164 = /* @__PURE__ */ $constructor("$ZodE164", (inst, def) => {
  def.pattern ?? (def.pattern = e164);
  $ZodStringFormat.init(inst, def);
});
function isValidJWT(token, algorithm = null) {
  try {
    const tokensParts = token.split(".");
    if (tokensParts.length !== 3)
      return false;
    const [header] = tokensParts;
    if (!header)
      return false;
    const parsedHeader = JSON.parse(atob(header));
    if ("typ" in parsedHeader && parsedHeader?.typ !== "JWT")
      return false;
    if (!parsedHeader.alg)
      return false;
    if (algorithm && (!("alg" in parsedHeader) || parsedHeader.alg !== algorithm))
      return false;
    return true;
  } catch {
    return false;
  }
}
var $ZodJWT = /* @__PURE__ */ $constructor("$ZodJWT", (inst, def) => {
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (isValidJWT(payload.value, def.alg))
      return;
    payload.issues.push({
      code: "invalid_format",
      format: "jwt",
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodNumber = /* @__PURE__ */ $constructor("$ZodNumber", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.pattern = inst._zod.bag.pattern ?? number;
  inst._zod.parse = (payload, _ctx) => {
    if (def.coerce)
      try {
        payload.value = Number(payload.value);
      } catch (_) {
      }
    const input2 = payload.value;
    if (typeof input2 === "number" && !Number.isNaN(input2) && Number.isFinite(input2)) {
      return payload;
    }
    const received2 = typeof input2 === "number" ? Number.isNaN(input2) ? "NaN" : !Number.isFinite(input2) ? "Infinity" : void 0 : void 0;
    payload.issues.push({
      expected: "number",
      code: "invalid_type",
      input: input2,
      inst,
      ...received2 ? { received: received2 } : {}
    });
    return payload;
  };
});
var $ZodNumberFormat = /* @__PURE__ */ $constructor("$ZodNumber", (inst, def) => {
  $ZodCheckNumberFormat.init(inst, def);
  $ZodNumber.init(inst, def);
});
var $ZodBoolean = /* @__PURE__ */ $constructor("$ZodBoolean", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.pattern = boolean;
  inst._zod.parse = (payload, _ctx) => {
    if (def.coerce)
      try {
        payload.value = Boolean(payload.value);
      } catch (_) {
      }
    const input2 = payload.value;
    if (typeof input2 === "boolean")
      return payload;
    payload.issues.push({
      expected: "boolean",
      code: "invalid_type",
      input: input2,
      inst
    });
    return payload;
  };
});
var $ZodNull = /* @__PURE__ */ $constructor("$ZodNull", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.pattern = _null;
  inst._zod.values = /* @__PURE__ */ new Set([null]);
  inst._zod.parse = (payload, _ctx) => {
    const input2 = payload.value;
    if (input2 === null)
      return payload;
    payload.issues.push({
      expected: "null",
      code: "invalid_type",
      input: input2,
      inst
    });
    return payload;
  };
});
var $ZodUnknown = /* @__PURE__ */ $constructor("$ZodUnknown", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.parse = (payload) => payload;
});
var $ZodNever = /* @__PURE__ */ $constructor("$ZodNever", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.parse = (payload, _ctx) => {
    payload.issues.push({
      expected: "never",
      code: "invalid_type",
      input: payload.value,
      inst
    });
    return payload;
  };
});
function handleArrayResult(result, final, index) {
  if (result.issues.length) {
    final.issues.push(...prefixIssues(index, result.issues));
  }
  final.value[index] = result.value;
}
var $ZodArray = /* @__PURE__ */ $constructor("$ZodArray", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.parse = (payload, ctx) => {
    const input2 = payload.value;
    if (!Array.isArray(input2)) {
      payload.issues.push({
        expected: "array",
        code: "invalid_type",
        input: input2,
        inst
      });
      return payload;
    }
    payload.value = Array(input2.length);
    const proms = [];
    for (let i = 0; i < input2.length; i++) {
      const item = input2[i];
      const result = def.element._zod.run({
        value: item,
        issues: []
      }, ctx);
      if (result instanceof Promise) {
        proms.push(result.then((result2) => handleArrayResult(result2, payload, i)));
      } else {
        handleArrayResult(result, payload, i);
      }
    }
    if (proms.length) {
      return Promise.all(proms).then(() => payload);
    }
    return payload;
  };
});
function handleObjectResult(result, final, key) {
  if (result.issues.length) {
    final.issues.push(...prefixIssues(key, result.issues));
  }
  final.value[key] = result.value;
}
function handleOptionalObjectResult(result, final, key, input2) {
  if (result.issues.length) {
    if (input2[key] === void 0) {
      if (key in input2) {
        final.value[key] = void 0;
      } else {
        final.value[key] = result.value;
      }
    } else {
      final.issues.push(...prefixIssues(key, result.issues));
    }
  } else if (result.value === void 0) {
    if (key in input2)
      final.value[key] = void 0;
  } else {
    final.value[key] = result.value;
  }
}
var $ZodObject = /* @__PURE__ */ $constructor("$ZodObject", (inst, def) => {
  $ZodType.init(inst, def);
  const _normalized = cached(() => {
    const keys = Object.keys(def.shape);
    for (const k of keys) {
      if (!(def.shape[k] instanceof $ZodType)) {
        throw new Error(`Invalid element at key "${k}": expected a Zod schema`);
      }
    }
    const okeys = optionalKeys(def.shape);
    return {
      shape: def.shape,
      keys,
      keySet: new Set(keys),
      numKeys: keys.length,
      optionalKeys: new Set(okeys)
    };
  });
  defineLazy(inst._zod, "propValues", () => {
    const shape = def.shape;
    const propValues = {};
    for (const key in shape) {
      const field = shape[key]._zod;
      if (field.values) {
        propValues[key] ?? (propValues[key] = /* @__PURE__ */ new Set());
        for (const v of field.values)
          propValues[key].add(v);
      }
    }
    return propValues;
  });
  const generateFastpass = (shape) => {
    const doc = new Doc(["shape", "payload", "ctx"]);
    const normalized = _normalized.value;
    const parseStr = (key) => {
      const k = esc(key);
      return `shape[${k}]._zod.run({ value: input[${k}], issues: [] }, ctx)`;
    };
    doc.write(`const input = payload.value;`);
    const ids = /* @__PURE__ */ Object.create(null);
    let counter = 0;
    for (const key of normalized.keys) {
      ids[key] = `key_${counter++}`;
    }
    doc.write(`const newResult = {}`);
    for (const key of normalized.keys) {
      if (normalized.optionalKeys.has(key)) {
        const id = ids[key];
        doc.write(`const ${id} = ${parseStr(key)};`);
        const k = esc(key);
        doc.write(`
        if (${id}.issues.length) {
          if (input[${k}] === undefined) {
            if (${k} in input) {
              newResult[${k}] = undefined;
            }
          } else {
            payload.issues = payload.issues.concat(
              ${id}.issues.map((iss) => ({
                ...iss,
                path: iss.path ? [${k}, ...iss.path] : [${k}],
              }))
            );
          }
        } else if (${id}.value === undefined) {
          if (${k} in input) newResult[${k}] = undefined;
        } else {
          newResult[${k}] = ${id}.value;
        }
        `);
      } else {
        const id = ids[key];
        doc.write(`const ${id} = ${parseStr(key)};`);
        doc.write(`
          if (${id}.issues.length) payload.issues = payload.issues.concat(${id}.issues.map(iss => ({
            ...iss,
            path: iss.path ? [${esc(key)}, ...iss.path] : [${esc(key)}]
          })));`);
        doc.write(`newResult[${esc(key)}] = ${id}.value`);
      }
    }
    doc.write(`payload.value = newResult;`);
    doc.write(`return payload;`);
    const fn = doc.compile();
    return (payload, ctx) => fn(shape, payload, ctx);
  };
  let fastpass;
  const isObject3 = isObject;
  const jit = !globalConfig.jitless;
  const allowsEval2 = allowsEval;
  const fastEnabled = jit && allowsEval2.value;
  const catchall = def.catchall;
  let value;
  inst._zod.parse = (payload, ctx) => {
    value ?? (value = _normalized.value);
    const input2 = payload.value;
    if (!isObject3(input2)) {
      payload.issues.push({
        expected: "object",
        code: "invalid_type",
        input: input2,
        inst
      });
      return payload;
    }
    const proms = [];
    if (jit && fastEnabled && ctx?.async === false && ctx.jitless !== true) {
      if (!fastpass)
        fastpass = generateFastpass(def.shape);
      payload = fastpass(payload, ctx);
    } else {
      payload.value = {};
      const shape = value.shape;
      for (const key of value.keys) {
        const el = shape[key];
        const r = el._zod.run({ value: input2[key], issues: [] }, ctx);
        const isOptional = el._zod.optin === "optional" && el._zod.optout === "optional";
        if (r instanceof Promise) {
          proms.push(r.then((r2) => isOptional ? handleOptionalObjectResult(r2, payload, key, input2) : handleObjectResult(r2, payload, key)));
        } else if (isOptional) {
          handleOptionalObjectResult(r, payload, key, input2);
        } else {
          handleObjectResult(r, payload, key);
        }
      }
    }
    if (!catchall) {
      return proms.length ? Promise.all(proms).then(() => payload) : payload;
    }
    const unrecognized = [];
    const keySet = value.keySet;
    const _catchall = catchall._zod;
    const t = _catchall.def.type;
    for (const key of Object.keys(input2)) {
      if (keySet.has(key))
        continue;
      if (t === "never") {
        unrecognized.push(key);
        continue;
      }
      const r = _catchall.run({ value: input2[key], issues: [] }, ctx);
      if (r instanceof Promise) {
        proms.push(r.then((r2) => handleObjectResult(r2, payload, key)));
      } else {
        handleObjectResult(r, payload, key);
      }
    }
    if (unrecognized.length) {
      payload.issues.push({
        code: "unrecognized_keys",
        keys: unrecognized,
        input: input2,
        inst
      });
    }
    if (!proms.length)
      return payload;
    return Promise.all(proms).then(() => {
      return payload;
    });
  };
});
function handleUnionResults(results, final, inst, ctx) {
  for (const result of results) {
    if (result.issues.length === 0) {
      final.value = result.value;
      return final;
    }
  }
  final.issues.push({
    code: "invalid_union",
    input: final.value,
    inst,
    errors: results.map((result) => result.issues.map((iss) => finalizeIssue(iss, ctx, config())))
  });
  return final;
}
var $ZodUnion = /* @__PURE__ */ $constructor("$ZodUnion", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazy(inst._zod, "optin", () => def.options.some((o) => o._zod.optin === "optional") ? "optional" : void 0);
  defineLazy(inst._zod, "optout", () => def.options.some((o) => o._zod.optout === "optional") ? "optional" : void 0);
  defineLazy(inst._zod, "values", () => {
    if (def.options.every((o) => o._zod.values)) {
      return new Set(def.options.flatMap((option) => Array.from(option._zod.values)));
    }
    return void 0;
  });
  defineLazy(inst._zod, "pattern", () => {
    if (def.options.every((o) => o._zod.pattern)) {
      const patterns = def.options.map((o) => o._zod.pattern);
      return new RegExp(`^(${patterns.map((p) => cleanRegex(p.source)).join("|")})$`);
    }
    return void 0;
  });
  inst._zod.parse = (payload, ctx) => {
    let async = false;
    const results = [];
    for (const option of def.options) {
      const result = option._zod.run({
        value: payload.value,
        issues: []
      }, ctx);
      if (result instanceof Promise) {
        results.push(result);
        async = true;
      } else {
        if (result.issues.length === 0)
          return result;
        results.push(result);
      }
    }
    if (!async)
      return handleUnionResults(results, payload, inst, ctx);
    return Promise.all(results).then((results2) => {
      return handleUnionResults(results2, payload, inst, ctx);
    });
  };
});
var $ZodIntersection = /* @__PURE__ */ $constructor("$ZodIntersection", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.parse = (payload, ctx) => {
    const input2 = payload.value;
    const left = def.left._zod.run({ value: input2, issues: [] }, ctx);
    const right = def.right._zod.run({ value: input2, issues: [] }, ctx);
    const async = left instanceof Promise || right instanceof Promise;
    if (async) {
      return Promise.all([left, right]).then(([left2, right2]) => {
        return handleIntersectionResults(payload, left2, right2);
      });
    }
    return handleIntersectionResults(payload, left, right);
  };
});
function mergeValues(a, b) {
  if (a === b) {
    return { valid: true, data: a };
  }
  if (a instanceof Date && b instanceof Date && +a === +b) {
    return { valid: true, data: a };
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const bKeys = Object.keys(b);
    const sharedKeys = Object.keys(a).filter((key) => bKeys.indexOf(key) !== -1);
    const newObj = { ...a, ...b };
    for (const key of sharedKeys) {
      const sharedValue = mergeValues(a[key], b[key]);
      if (!sharedValue.valid) {
        return {
          valid: false,
          mergeErrorPath: [key, ...sharedValue.mergeErrorPath]
        };
      }
      newObj[key] = sharedValue.data;
    }
    return { valid: true, data: newObj };
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      return { valid: false, mergeErrorPath: [] };
    }
    const newArray = [];
    for (let index = 0; index < a.length; index++) {
      const itemA = a[index];
      const itemB = b[index];
      const sharedValue = mergeValues(itemA, itemB);
      if (!sharedValue.valid) {
        return {
          valid: false,
          mergeErrorPath: [index, ...sharedValue.mergeErrorPath]
        };
      }
      newArray.push(sharedValue.data);
    }
    return { valid: true, data: newArray };
  }
  return { valid: false, mergeErrorPath: [] };
}
function handleIntersectionResults(result, left, right) {
  if (left.issues.length) {
    result.issues.push(...left.issues);
  }
  if (right.issues.length) {
    result.issues.push(...right.issues);
  }
  if (aborted(result))
    return result;
  const merged = mergeValues(left.value, right.value);
  if (!merged.valid) {
    throw new Error(`Unmergable intersection. Error path: ${JSON.stringify(merged.mergeErrorPath)}`);
  }
  result.value = merged.data;
  return result;
}
var $ZodRecord = /* @__PURE__ */ $constructor("$ZodRecord", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.parse = (payload, ctx) => {
    const input2 = payload.value;
    if (!isPlainObject(input2)) {
      payload.issues.push({
        expected: "record",
        code: "invalid_type",
        input: input2,
        inst
      });
      return payload;
    }
    const proms = [];
    if (def.keyType._zod.values) {
      const values = def.keyType._zod.values;
      payload.value = {};
      for (const key of values) {
        if (typeof key === "string" || typeof key === "number" || typeof key === "symbol") {
          const result = def.valueType._zod.run({ value: input2[key], issues: [] }, ctx);
          if (result instanceof Promise) {
            proms.push(result.then((result2) => {
              if (result2.issues.length) {
                payload.issues.push(...prefixIssues(key, result2.issues));
              }
              payload.value[key] = result2.value;
            }));
          } else {
            if (result.issues.length) {
              payload.issues.push(...prefixIssues(key, result.issues));
            }
            payload.value[key] = result.value;
          }
        }
      }
      let unrecognized;
      for (const key in input2) {
        if (!values.has(key)) {
          unrecognized = unrecognized ?? [];
          unrecognized.push(key);
        }
      }
      if (unrecognized && unrecognized.length > 0) {
        payload.issues.push({
          code: "unrecognized_keys",
          input: input2,
          inst,
          keys: unrecognized
        });
      }
    } else {
      payload.value = {};
      for (const key of Reflect.ownKeys(input2)) {
        if (key === "__proto__")
          continue;
        const keyResult = def.keyType._zod.run({ value: key, issues: [] }, ctx);
        if (keyResult instanceof Promise) {
          throw new Error("Async schemas not supported in object keys currently");
        }
        if (keyResult.issues.length) {
          payload.issues.push({
            origin: "record",
            code: "invalid_key",
            issues: keyResult.issues.map((iss) => finalizeIssue(iss, ctx, config())),
            input: key,
            path: [key],
            inst
          });
          payload.value[keyResult.value] = keyResult.value;
          continue;
        }
        const result = def.valueType._zod.run({ value: input2[key], issues: [] }, ctx);
        if (result instanceof Promise) {
          proms.push(result.then((result2) => {
            if (result2.issues.length) {
              payload.issues.push(...prefixIssues(key, result2.issues));
            }
            payload.value[keyResult.value] = result2.value;
          }));
        } else {
          if (result.issues.length) {
            payload.issues.push(...prefixIssues(key, result.issues));
          }
          payload.value[keyResult.value] = result.value;
        }
      }
    }
    if (proms.length) {
      return Promise.all(proms).then(() => payload);
    }
    return payload;
  };
});
var $ZodEnum = /* @__PURE__ */ $constructor("$ZodEnum", (inst, def) => {
  $ZodType.init(inst, def);
  const values = getEnumValues(def.entries);
  inst._zod.values = new Set(values);
  inst._zod.pattern = new RegExp(`^(${values.filter((k) => propertyKeyTypes.has(typeof k)).map((o) => typeof o === "string" ? escapeRegex(o) : o.toString()).join("|")})$`);
  inst._zod.parse = (payload, _ctx) => {
    const input2 = payload.value;
    if (inst._zod.values.has(input2)) {
      return payload;
    }
    payload.issues.push({
      code: "invalid_value",
      values,
      input: input2,
      inst
    });
    return payload;
  };
});
var $ZodLiteral = /* @__PURE__ */ $constructor("$ZodLiteral", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.values = new Set(def.values);
  inst._zod.pattern = new RegExp(`^(${def.values.map((o) => typeof o === "string" ? escapeRegex(o) : o ? o.toString() : String(o)).join("|")})$`);
  inst._zod.parse = (payload, _ctx) => {
    const input2 = payload.value;
    if (inst._zod.values.has(input2)) {
      return payload;
    }
    payload.issues.push({
      code: "invalid_value",
      values: def.values,
      input: input2,
      inst
    });
    return payload;
  };
});
var $ZodTransform = /* @__PURE__ */ $constructor("$ZodTransform", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.parse = (payload, _ctx) => {
    const _out = def.transform(payload.value, payload);
    if (_ctx.async) {
      const output2 = _out instanceof Promise ? _out : Promise.resolve(_out);
      return output2.then((output3) => {
        payload.value = output3;
        return payload;
      });
    }
    if (_out instanceof Promise) {
      throw new $ZodAsyncError();
    }
    payload.value = _out;
    return payload;
  };
});
var $ZodOptional = /* @__PURE__ */ $constructor("$ZodOptional", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.optin = "optional";
  inst._zod.optout = "optional";
  defineLazy(inst._zod, "values", () => {
    return def.innerType._zod.values ? /* @__PURE__ */ new Set([...def.innerType._zod.values, void 0]) : void 0;
  });
  defineLazy(inst._zod, "pattern", () => {
    const pattern = def.innerType._zod.pattern;
    return pattern ? new RegExp(`^(${cleanRegex(pattern.source)})?$`) : void 0;
  });
  inst._zod.parse = (payload, ctx) => {
    if (def.innerType._zod.optin === "optional") {
      return def.innerType._zod.run(payload, ctx);
    }
    if (payload.value === void 0) {
      return payload;
    }
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodNullable = /* @__PURE__ */ $constructor("$ZodNullable", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazy(inst._zod, "optin", () => def.innerType._zod.optin);
  defineLazy(inst._zod, "optout", () => def.innerType._zod.optout);
  defineLazy(inst._zod, "pattern", () => {
    const pattern = def.innerType._zod.pattern;
    return pattern ? new RegExp(`^(${cleanRegex(pattern.source)}|null)$`) : void 0;
  });
  defineLazy(inst._zod, "values", () => {
    return def.innerType._zod.values ? /* @__PURE__ */ new Set([...def.innerType._zod.values, null]) : void 0;
  });
  inst._zod.parse = (payload, ctx) => {
    if (payload.value === null)
      return payload;
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodDefault = /* @__PURE__ */ $constructor("$ZodDefault", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.optin = "optional";
  defineLazy(inst._zod, "values", () => def.innerType._zod.values);
  inst._zod.parse = (payload, ctx) => {
    if (payload.value === void 0) {
      payload.value = def.defaultValue;
      return payload;
    }
    const result = def.innerType._zod.run(payload, ctx);
    if (result instanceof Promise) {
      return result.then((result2) => handleDefaultResult(result2, def));
    }
    return handleDefaultResult(result, def);
  };
});
function handleDefaultResult(payload, def) {
  if (payload.value === void 0) {
    payload.value = def.defaultValue;
  }
  return payload;
}
var $ZodPrefault = /* @__PURE__ */ $constructor("$ZodPrefault", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.optin = "optional";
  defineLazy(inst._zod, "values", () => def.innerType._zod.values);
  inst._zod.parse = (payload, ctx) => {
    if (payload.value === void 0) {
      payload.value = def.defaultValue;
    }
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodNonOptional = /* @__PURE__ */ $constructor("$ZodNonOptional", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazy(inst._zod, "values", () => {
    const v = def.innerType._zod.values;
    return v ? new Set([...v].filter((x) => x !== void 0)) : void 0;
  });
  inst._zod.parse = (payload, ctx) => {
    const result = def.innerType._zod.run(payload, ctx);
    if (result instanceof Promise) {
      return result.then((result2) => handleNonOptionalResult(result2, inst));
    }
    return handleNonOptionalResult(result, inst);
  };
});
function handleNonOptionalResult(payload, inst) {
  if (!payload.issues.length && payload.value === void 0) {
    payload.issues.push({
      code: "invalid_type",
      expected: "nonoptional",
      input: payload.value,
      inst
    });
  }
  return payload;
}
var $ZodCatch = /* @__PURE__ */ $constructor("$ZodCatch", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.optin = "optional";
  defineLazy(inst._zod, "optout", () => def.innerType._zod.optout);
  defineLazy(inst._zod, "values", () => def.innerType._zod.values);
  inst._zod.parse = (payload, ctx) => {
    const result = def.innerType._zod.run(payload, ctx);
    if (result instanceof Promise) {
      return result.then((result2) => {
        payload.value = result2.value;
        if (result2.issues.length) {
          payload.value = def.catchValue({
            ...payload,
            error: {
              issues: result2.issues.map((iss) => finalizeIssue(iss, ctx, config()))
            },
            input: payload.value
          });
          payload.issues = [];
        }
        return payload;
      });
    }
    payload.value = result.value;
    if (result.issues.length) {
      payload.value = def.catchValue({
        ...payload,
        error: {
          issues: result.issues.map((iss) => finalizeIssue(iss, ctx, config()))
        },
        input: payload.value
      });
      payload.issues = [];
    }
    return payload;
  };
});
var $ZodPipe = /* @__PURE__ */ $constructor("$ZodPipe", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazy(inst._zod, "values", () => def.in._zod.values);
  defineLazy(inst._zod, "optin", () => def.in._zod.optin);
  defineLazy(inst._zod, "optout", () => def.out._zod.optout);
  inst._zod.parse = (payload, ctx) => {
    const left = def.in._zod.run(payload, ctx);
    if (left instanceof Promise) {
      return left.then((left2) => handlePipeResult(left2, def, ctx));
    }
    return handlePipeResult(left, def, ctx);
  };
});
function handlePipeResult(left, def, ctx) {
  if (aborted(left)) {
    return left;
  }
  return def.out._zod.run({ value: left.value, issues: left.issues }, ctx);
}
var $ZodReadonly = /* @__PURE__ */ $constructor("$ZodReadonly", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazy(inst._zod, "propValues", () => def.innerType._zod.propValues);
  defineLazy(inst._zod, "values", () => def.innerType._zod.values);
  defineLazy(inst._zod, "optin", () => def.innerType._zod.optin);
  defineLazy(inst._zod, "optout", () => def.innerType._zod.optout);
  inst._zod.parse = (payload, ctx) => {
    const result = def.innerType._zod.run(payload, ctx);
    if (result instanceof Promise) {
      return result.then(handleReadonlyResult);
    }
    return handleReadonlyResult(result);
  };
});
function handleReadonlyResult(payload) {
  payload.value = Object.freeze(payload.value);
  return payload;
}
var $ZodCustom = /* @__PURE__ */ $constructor("$ZodCustom", (inst, def) => {
  $ZodCheck.init(inst, def);
  $ZodType.init(inst, def);
  inst._zod.parse = (payload, _) => {
    return payload;
  };
  inst._zod.check = (payload) => {
    const input2 = payload.value;
    const r = def.fn(input2);
    if (r instanceof Promise) {
      return r.then((r2) => handleRefineResult(r2, payload, input2, inst));
    }
    handleRefineResult(r, payload, input2, inst);
    return;
  };
});
function handleRefineResult(result, payload, input2, inst) {
  if (!result) {
    const _iss = {
      code: "custom",
      input: input2,
      inst,
      // incorporates params.error into issue reporting
      path: [...inst._zod.def.path ?? []],
      // incorporates params.error into issue reporting
      continue: !inst._zod.def.abort
      // params: inst._zod.def.params,
    };
    if (inst._zod.def.params)
      _iss.params = inst._zod.def.params;
    payload.issues.push(issue(_iss));
  }
}

// node_modules/zod/v4/locales/en.js
var parsedType = (data) => {
  const t = typeof data;
  switch (t) {
    case "number": {
      return Number.isNaN(data) ? "NaN" : "number";
    }
    case "object": {
      if (Array.isArray(data)) {
        return "array";
      }
      if (data === null) {
        return "null";
      }
      if (Object.getPrototypeOf(data) !== Object.prototype && data.constructor) {
        return data.constructor.name;
      }
    }
  }
  return t;
};
var error = () => {
  const Sizable = {
    string: { unit: "characters", verb: "to have" },
    file: { unit: "bytes", verb: "to have" },
    array: { unit: "items", verb: "to have" },
    set: { unit: "items", verb: "to have" }
  };
  function getSizing(origin) {
    return Sizable[origin] ?? null;
  }
  const Nouns = {
    regex: "input",
    email: "email address",
    url: "URL",
    emoji: "emoji",
    uuid: "UUID",
    uuidv4: "UUIDv4",
    uuidv6: "UUIDv6",
    nanoid: "nanoid",
    guid: "GUID",
    cuid: "cuid",
    cuid2: "cuid2",
    ulid: "ULID",
    xid: "XID",
    ksuid: "KSUID",
    datetime: "ISO datetime",
    date: "ISO date",
    time: "ISO time",
    duration: "ISO duration",
    ipv4: "IPv4 address",
    ipv6: "IPv6 address",
    cidrv4: "IPv4 range",
    cidrv6: "IPv6 range",
    base64: "base64-encoded string",
    base64url: "base64url-encoded string",
    json_string: "JSON string",
    e164: "E.164 number",
    jwt: "JWT",
    template_literal: "input"
  };
  return (issue2) => {
    switch (issue2.code) {
      case "invalid_type":
        return `Invalid input: expected ${issue2.expected}, received ${parsedType(issue2.input)}`;
      case "invalid_value":
        if (issue2.values.length === 1)
          return `Invalid input: expected ${stringifyPrimitive(issue2.values[0])}`;
        return `Invalid option: expected one of ${joinValues(issue2.values, "|")}`;
      case "too_big": {
        const adj = issue2.inclusive ? "<=" : "<";
        const sizing = getSizing(issue2.origin);
        if (sizing)
          return `Too big: expected ${issue2.origin ?? "value"} to have ${adj}${issue2.maximum.toString()} ${sizing.unit ?? "elements"}`;
        return `Too big: expected ${issue2.origin ?? "value"} to be ${adj}${issue2.maximum.toString()}`;
      }
      case "too_small": {
        const adj = issue2.inclusive ? ">=" : ">";
        const sizing = getSizing(issue2.origin);
        if (sizing) {
          return `Too small: expected ${issue2.origin} to have ${adj}${issue2.minimum.toString()} ${sizing.unit}`;
        }
        return `Too small: expected ${issue2.origin} to be ${adj}${issue2.minimum.toString()}`;
      }
      case "invalid_format": {
        const _issue = issue2;
        if (_issue.format === "starts_with") {
          return `Invalid string: must start with "${_issue.prefix}"`;
        }
        if (_issue.format === "ends_with")
          return `Invalid string: must end with "${_issue.suffix}"`;
        if (_issue.format === "includes")
          return `Invalid string: must include "${_issue.includes}"`;
        if (_issue.format === "regex")
          return `Invalid string: must match pattern ${_issue.pattern}`;
        return `Invalid ${Nouns[_issue.format] ?? issue2.format}`;
      }
      case "not_multiple_of":
        return `Invalid number: must be a multiple of ${issue2.divisor}`;
      case "unrecognized_keys":
        return `Unrecognized key${issue2.keys.length > 1 ? "s" : ""}: ${joinValues(issue2.keys, ", ")}`;
      case "invalid_key":
        return `Invalid key in ${issue2.origin}`;
      case "invalid_union":
        return "Invalid input";
      case "invalid_element":
        return `Invalid value in ${issue2.origin}`;
      default:
        return `Invalid input`;
    }
  };
};
function en_default() {
  return {
    localeError: error()
  };
}

// node_modules/zod/v4/core/registries.js
var $output = Symbol("ZodOutput");
var $input = Symbol("ZodInput");
var $ZodRegistry = class {
  constructor() {
    this._map = /* @__PURE__ */ new Map();
    this._idmap = /* @__PURE__ */ new Map();
  }
  add(schema, ..._meta) {
    const meta = _meta[0];
    this._map.set(schema, meta);
    if (meta && typeof meta === "object" && "id" in meta) {
      if (this._idmap.has(meta.id)) {
        throw new Error(`ID ${meta.id} already exists in the registry`);
      }
      this._idmap.set(meta.id, schema);
    }
    return this;
  }
  clear() {
    this._map = /* @__PURE__ */ new Map();
    this._idmap = /* @__PURE__ */ new Map();
    return this;
  }
  remove(schema) {
    const meta = this._map.get(schema);
    if (meta && typeof meta === "object" && "id" in meta) {
      this._idmap.delete(meta.id);
    }
    this._map.delete(schema);
    return this;
  }
  get(schema) {
    const p = schema._zod.parent;
    if (p) {
      const pm = { ...this.get(p) ?? {} };
      delete pm.id;
      return { ...pm, ...this._map.get(schema) };
    }
    return this._map.get(schema);
  }
  has(schema) {
    return this._map.has(schema);
  }
};
function registry() {
  return new $ZodRegistry();
}
var globalRegistry = /* @__PURE__ */ registry();

// node_modules/zod/v4/core/api.js
function _string(Class2, params) {
  return new Class2({
    type: "string",
    ...normalizeParams(params)
  });
}
function _email(Class2, params) {
  return new Class2({
    type: "string",
    format: "email",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _guid(Class2, params) {
  return new Class2({
    type: "string",
    format: "guid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _uuid(Class2, params) {
  return new Class2({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _uuidv4(Class2, params) {
  return new Class2({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    version: "v4",
    ...normalizeParams(params)
  });
}
function _uuidv6(Class2, params) {
  return new Class2({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    version: "v6",
    ...normalizeParams(params)
  });
}
function _uuidv7(Class2, params) {
  return new Class2({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    version: "v7",
    ...normalizeParams(params)
  });
}
function _url(Class2, params) {
  return new Class2({
    type: "string",
    format: "url",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _emoji2(Class2, params) {
  return new Class2({
    type: "string",
    format: "emoji",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _nanoid(Class2, params) {
  return new Class2({
    type: "string",
    format: "nanoid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _cuid(Class2, params) {
  return new Class2({
    type: "string",
    format: "cuid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _cuid2(Class2, params) {
  return new Class2({
    type: "string",
    format: "cuid2",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _ulid(Class2, params) {
  return new Class2({
    type: "string",
    format: "ulid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _xid(Class2, params) {
  return new Class2({
    type: "string",
    format: "xid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _ksuid(Class2, params) {
  return new Class2({
    type: "string",
    format: "ksuid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _ipv4(Class2, params) {
  return new Class2({
    type: "string",
    format: "ipv4",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _ipv6(Class2, params) {
  return new Class2({
    type: "string",
    format: "ipv6",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _cidrv4(Class2, params) {
  return new Class2({
    type: "string",
    format: "cidrv4",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _cidrv6(Class2, params) {
  return new Class2({
    type: "string",
    format: "cidrv6",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _base64(Class2, params) {
  return new Class2({
    type: "string",
    format: "base64",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _base64url(Class2, params) {
  return new Class2({
    type: "string",
    format: "base64url",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _e164(Class2, params) {
  return new Class2({
    type: "string",
    format: "e164",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _jwt(Class2, params) {
  return new Class2({
    type: "string",
    format: "jwt",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _isoDateTime(Class2, params) {
  return new Class2({
    type: "string",
    format: "datetime",
    check: "string_format",
    offset: false,
    local: false,
    precision: null,
    ...normalizeParams(params)
  });
}
function _isoDate(Class2, params) {
  return new Class2({
    type: "string",
    format: "date",
    check: "string_format",
    ...normalizeParams(params)
  });
}
function _isoTime(Class2, params) {
  return new Class2({
    type: "string",
    format: "time",
    check: "string_format",
    precision: null,
    ...normalizeParams(params)
  });
}
function _isoDuration(Class2, params) {
  return new Class2({
    type: "string",
    format: "duration",
    check: "string_format",
    ...normalizeParams(params)
  });
}
function _number(Class2, params) {
  return new Class2({
    type: "number",
    checks: [],
    ...normalizeParams(params)
  });
}
function _int(Class2, params) {
  return new Class2({
    type: "number",
    check: "number_format",
    abort: false,
    format: "safeint",
    ...normalizeParams(params)
  });
}
function _boolean(Class2, params) {
  return new Class2({
    type: "boolean",
    ...normalizeParams(params)
  });
}
function _null2(Class2, params) {
  return new Class2({
    type: "null",
    ...normalizeParams(params)
  });
}
function _unknown(Class2) {
  return new Class2({
    type: "unknown"
  });
}
function _never(Class2, params) {
  return new Class2({
    type: "never",
    ...normalizeParams(params)
  });
}
function _lt(value, params) {
  return new $ZodCheckLessThan({
    check: "less_than",
    ...normalizeParams(params),
    value,
    inclusive: false
  });
}
function _lte(value, params) {
  return new $ZodCheckLessThan({
    check: "less_than",
    ...normalizeParams(params),
    value,
    inclusive: true
  });
}
function _gt(value, params) {
  return new $ZodCheckGreaterThan({
    check: "greater_than",
    ...normalizeParams(params),
    value,
    inclusive: false
  });
}
function _gte(value, params) {
  return new $ZodCheckGreaterThan({
    check: "greater_than",
    ...normalizeParams(params),
    value,
    inclusive: true
  });
}
function _multipleOf(value, params) {
  return new $ZodCheckMultipleOf({
    check: "multiple_of",
    ...normalizeParams(params),
    value
  });
}
function _maxLength(maximum, params) {
  const ch = new $ZodCheckMaxLength({
    check: "max_length",
    ...normalizeParams(params),
    maximum
  });
  return ch;
}
function _minLength(minimum, params) {
  return new $ZodCheckMinLength({
    check: "min_length",
    ...normalizeParams(params),
    minimum
  });
}
function _length(length, params) {
  return new $ZodCheckLengthEquals({
    check: "length_equals",
    ...normalizeParams(params),
    length
  });
}
function _regex(pattern, params) {
  return new $ZodCheckRegex({
    check: "string_format",
    format: "regex",
    ...normalizeParams(params),
    pattern
  });
}
function _lowercase(params) {
  return new $ZodCheckLowerCase({
    check: "string_format",
    format: "lowercase",
    ...normalizeParams(params)
  });
}
function _uppercase(params) {
  return new $ZodCheckUpperCase({
    check: "string_format",
    format: "uppercase",
    ...normalizeParams(params)
  });
}
function _includes(includes, params) {
  return new $ZodCheckIncludes({
    check: "string_format",
    format: "includes",
    ...normalizeParams(params),
    includes
  });
}
function _startsWith(prefix, params) {
  return new $ZodCheckStartsWith({
    check: "string_format",
    format: "starts_with",
    ...normalizeParams(params),
    prefix
  });
}
function _endsWith(suffix, params) {
  return new $ZodCheckEndsWith({
    check: "string_format",
    format: "ends_with",
    ...normalizeParams(params),
    suffix
  });
}
function _overwrite(tx) {
  return new $ZodCheckOverwrite({
    check: "overwrite",
    tx
  });
}
function _normalize(form) {
  return _overwrite((input2) => input2.normalize(form));
}
function _trim() {
  return _overwrite((input2) => input2.trim());
}
function _toLowerCase() {
  return _overwrite((input2) => input2.toLowerCase());
}
function _toUpperCase() {
  return _overwrite((input2) => input2.toUpperCase());
}
function _array(Class2, element, params) {
  return new Class2({
    type: "array",
    element,
    // get element() {
    //   return element;
    // },
    ...normalizeParams(params)
  });
}
function _refine(Class2, fn, _params) {
  const schema = new Class2({
    type: "custom",
    check: "custom",
    fn,
    ...normalizeParams(_params)
  });
  return schema;
}

// node_modules/zod/v4/classic/iso.js
var iso_exports = {};
__export(iso_exports, {
  ZodISODate: () => ZodISODate,
  ZodISODateTime: () => ZodISODateTime,
  ZodISODuration: () => ZodISODuration,
  ZodISOTime: () => ZodISOTime,
  date: () => date2,
  datetime: () => datetime2,
  duration: () => duration2,
  time: () => time2
});
var ZodISODateTime = /* @__PURE__ */ $constructor("ZodISODateTime", (inst, def) => {
  $ZodISODateTime.init(inst, def);
  ZodStringFormat.init(inst, def);
});
function datetime2(params) {
  return _isoDateTime(ZodISODateTime, params);
}
var ZodISODate = /* @__PURE__ */ $constructor("ZodISODate", (inst, def) => {
  $ZodISODate.init(inst, def);
  ZodStringFormat.init(inst, def);
});
function date2(params) {
  return _isoDate(ZodISODate, params);
}
var ZodISOTime = /* @__PURE__ */ $constructor("ZodISOTime", (inst, def) => {
  $ZodISOTime.init(inst, def);
  ZodStringFormat.init(inst, def);
});
function time2(params) {
  return _isoTime(ZodISOTime, params);
}
var ZodISODuration = /* @__PURE__ */ $constructor("ZodISODuration", (inst, def) => {
  $ZodISODuration.init(inst, def);
  ZodStringFormat.init(inst, def);
});
function duration2(params) {
  return _isoDuration(ZodISODuration, params);
}

// node_modules/zod/v4/classic/errors.js
var initializer2 = (inst, issues) => {
  $ZodError.init(inst, issues);
  inst.name = "ZodError";
  Object.defineProperties(inst, {
    format: {
      value: (mapper) => formatError(inst, mapper)
      // enumerable: false,
    },
    flatten: {
      value: (mapper) => flattenError(inst, mapper)
      // enumerable: false,
    },
    addIssue: {
      value: (issue2) => inst.issues.push(issue2)
      // enumerable: false,
    },
    addIssues: {
      value: (issues2) => inst.issues.push(...issues2)
      // enumerable: false,
    },
    isEmpty: {
      get() {
        return inst.issues.length === 0;
      }
      // enumerable: false,
    }
  });
};
var ZodError = $constructor("ZodError", initializer2);
var ZodRealError = $constructor("ZodError", initializer2, {
  Parent: Error
});

// node_modules/zod/v4/classic/parse.js
var parse = /* @__PURE__ */ _parse(ZodRealError);
var parseAsync = /* @__PURE__ */ _parseAsync(ZodRealError);
var safeParse2 = /* @__PURE__ */ _safeParse(ZodRealError);
var safeParseAsync2 = /* @__PURE__ */ _safeParseAsync(ZodRealError);

// node_modules/zod/v4/classic/schemas.js
var ZodType = /* @__PURE__ */ $constructor("ZodType", (inst, def) => {
  $ZodType.init(inst, def);
  inst.def = def;
  Object.defineProperty(inst, "_def", { value: def });
  inst.check = (...checks) => {
    return inst.clone(
      {
        ...def,
        checks: [
          ...def.checks ?? [],
          ...checks.map((ch) => typeof ch === "function" ? { _zod: { check: ch, def: { check: "custom" }, onattach: [] } } : ch)
        ]
      }
      // { parent: true }
    );
  };
  inst.clone = (def2, params) => clone(inst, def2, params);
  inst.brand = () => inst;
  inst.register = ((reg, meta) => {
    reg.add(inst, meta);
    return inst;
  });
  inst.parse = (data, params) => parse(inst, data, params, { callee: inst.parse });
  inst.safeParse = (data, params) => safeParse2(inst, data, params);
  inst.parseAsync = async (data, params) => parseAsync(inst, data, params, { callee: inst.parseAsync });
  inst.safeParseAsync = async (data, params) => safeParseAsync2(inst, data, params);
  inst.spa = inst.safeParseAsync;
  inst.refine = (check2, params) => inst.check(refine(check2, params));
  inst.superRefine = (refinement) => inst.check(superRefine(refinement));
  inst.overwrite = (fn) => inst.check(_overwrite(fn));
  inst.optional = () => optional(inst);
  inst.nullable = () => nullable(inst);
  inst.nullish = () => optional(nullable(inst));
  inst.nonoptional = (params) => nonoptional(inst, params);
  inst.array = () => array(inst);
  inst.or = (arg) => union([inst, arg]);
  inst.and = (arg) => intersection(inst, arg);
  inst.transform = (tx) => pipe(inst, transform(tx));
  inst.default = (def2) => _default(inst, def2);
  inst.prefault = (def2) => prefault(inst, def2);
  inst.catch = (params) => _catch(inst, params);
  inst.pipe = (target) => pipe(inst, target);
  inst.readonly = () => readonly(inst);
  inst.describe = (description) => {
    const cl = inst.clone();
    globalRegistry.add(cl, { description });
    return cl;
  };
  Object.defineProperty(inst, "description", {
    get() {
      return globalRegistry.get(inst)?.description;
    },
    configurable: true
  });
  inst.meta = (...args) => {
    if (args.length === 0) {
      return globalRegistry.get(inst);
    }
    const cl = inst.clone();
    globalRegistry.add(cl, args[0]);
    return cl;
  };
  inst.isOptional = () => inst.safeParse(void 0).success;
  inst.isNullable = () => inst.safeParse(null).success;
  return inst;
});
var _ZodString = /* @__PURE__ */ $constructor("_ZodString", (inst, def) => {
  $ZodString.init(inst, def);
  ZodType.init(inst, def);
  const bag = inst._zod.bag;
  inst.format = bag.format ?? null;
  inst.minLength = bag.minimum ?? null;
  inst.maxLength = bag.maximum ?? null;
  inst.regex = (...args) => inst.check(_regex(...args));
  inst.includes = (...args) => inst.check(_includes(...args));
  inst.startsWith = (...args) => inst.check(_startsWith(...args));
  inst.endsWith = (...args) => inst.check(_endsWith(...args));
  inst.min = (...args) => inst.check(_minLength(...args));
  inst.max = (...args) => inst.check(_maxLength(...args));
  inst.length = (...args) => inst.check(_length(...args));
  inst.nonempty = (...args) => inst.check(_minLength(1, ...args));
  inst.lowercase = (params) => inst.check(_lowercase(params));
  inst.uppercase = (params) => inst.check(_uppercase(params));
  inst.trim = () => inst.check(_trim());
  inst.normalize = (...args) => inst.check(_normalize(...args));
  inst.toLowerCase = () => inst.check(_toLowerCase());
  inst.toUpperCase = () => inst.check(_toUpperCase());
});
var ZodString = /* @__PURE__ */ $constructor("ZodString", (inst, def) => {
  $ZodString.init(inst, def);
  _ZodString.init(inst, def);
  inst.email = (params) => inst.check(_email(ZodEmail, params));
  inst.url = (params) => inst.check(_url(ZodURL, params));
  inst.jwt = (params) => inst.check(_jwt(ZodJWT, params));
  inst.emoji = (params) => inst.check(_emoji2(ZodEmoji, params));
  inst.guid = (params) => inst.check(_guid(ZodGUID, params));
  inst.uuid = (params) => inst.check(_uuid(ZodUUID, params));
  inst.uuidv4 = (params) => inst.check(_uuidv4(ZodUUID, params));
  inst.uuidv6 = (params) => inst.check(_uuidv6(ZodUUID, params));
  inst.uuidv7 = (params) => inst.check(_uuidv7(ZodUUID, params));
  inst.nanoid = (params) => inst.check(_nanoid(ZodNanoID, params));
  inst.guid = (params) => inst.check(_guid(ZodGUID, params));
  inst.cuid = (params) => inst.check(_cuid(ZodCUID, params));
  inst.cuid2 = (params) => inst.check(_cuid2(ZodCUID2, params));
  inst.ulid = (params) => inst.check(_ulid(ZodULID, params));
  inst.base64 = (params) => inst.check(_base64(ZodBase64, params));
  inst.base64url = (params) => inst.check(_base64url(ZodBase64URL, params));
  inst.xid = (params) => inst.check(_xid(ZodXID, params));
  inst.ksuid = (params) => inst.check(_ksuid(ZodKSUID, params));
  inst.ipv4 = (params) => inst.check(_ipv4(ZodIPv4, params));
  inst.ipv6 = (params) => inst.check(_ipv6(ZodIPv6, params));
  inst.cidrv4 = (params) => inst.check(_cidrv4(ZodCIDRv4, params));
  inst.cidrv6 = (params) => inst.check(_cidrv6(ZodCIDRv6, params));
  inst.e164 = (params) => inst.check(_e164(ZodE164, params));
  inst.datetime = (params) => inst.check(datetime2(params));
  inst.date = (params) => inst.check(date2(params));
  inst.time = (params) => inst.check(time2(params));
  inst.duration = (params) => inst.check(duration2(params));
});
function string2(params) {
  return _string(ZodString, params);
}
var ZodStringFormat = /* @__PURE__ */ $constructor("ZodStringFormat", (inst, def) => {
  $ZodStringFormat.init(inst, def);
  _ZodString.init(inst, def);
});
var ZodEmail = /* @__PURE__ */ $constructor("ZodEmail", (inst, def) => {
  $ZodEmail.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodGUID = /* @__PURE__ */ $constructor("ZodGUID", (inst, def) => {
  $ZodGUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodUUID = /* @__PURE__ */ $constructor("ZodUUID", (inst, def) => {
  $ZodUUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodURL = /* @__PURE__ */ $constructor("ZodURL", (inst, def) => {
  $ZodURL.init(inst, def);
  ZodStringFormat.init(inst, def);
});
function url(params) {
  return _url(ZodURL, params);
}
var ZodEmoji = /* @__PURE__ */ $constructor("ZodEmoji", (inst, def) => {
  $ZodEmoji.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodNanoID = /* @__PURE__ */ $constructor("ZodNanoID", (inst, def) => {
  $ZodNanoID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCUID = /* @__PURE__ */ $constructor("ZodCUID", (inst, def) => {
  $ZodCUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCUID2 = /* @__PURE__ */ $constructor("ZodCUID2", (inst, def) => {
  $ZodCUID2.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodULID = /* @__PURE__ */ $constructor("ZodULID", (inst, def) => {
  $ZodULID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodXID = /* @__PURE__ */ $constructor("ZodXID", (inst, def) => {
  $ZodXID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodKSUID = /* @__PURE__ */ $constructor("ZodKSUID", (inst, def) => {
  $ZodKSUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodIPv4 = /* @__PURE__ */ $constructor("ZodIPv4", (inst, def) => {
  $ZodIPv4.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodIPv6 = /* @__PURE__ */ $constructor("ZodIPv6", (inst, def) => {
  $ZodIPv6.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCIDRv4 = /* @__PURE__ */ $constructor("ZodCIDRv4", (inst, def) => {
  $ZodCIDRv4.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCIDRv6 = /* @__PURE__ */ $constructor("ZodCIDRv6", (inst, def) => {
  $ZodCIDRv6.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodBase64 = /* @__PURE__ */ $constructor("ZodBase64", (inst, def) => {
  $ZodBase64.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodBase64URL = /* @__PURE__ */ $constructor("ZodBase64URL", (inst, def) => {
  $ZodBase64URL.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodE164 = /* @__PURE__ */ $constructor("ZodE164", (inst, def) => {
  $ZodE164.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodJWT = /* @__PURE__ */ $constructor("ZodJWT", (inst, def) => {
  $ZodJWT.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodNumber = /* @__PURE__ */ $constructor("ZodNumber", (inst, def) => {
  $ZodNumber.init(inst, def);
  ZodType.init(inst, def);
  inst.gt = (value, params) => inst.check(_gt(value, params));
  inst.gte = (value, params) => inst.check(_gte(value, params));
  inst.min = (value, params) => inst.check(_gte(value, params));
  inst.lt = (value, params) => inst.check(_lt(value, params));
  inst.lte = (value, params) => inst.check(_lte(value, params));
  inst.max = (value, params) => inst.check(_lte(value, params));
  inst.int = (params) => inst.check(int(params));
  inst.safe = (params) => inst.check(int(params));
  inst.positive = (params) => inst.check(_gt(0, params));
  inst.nonnegative = (params) => inst.check(_gte(0, params));
  inst.negative = (params) => inst.check(_lt(0, params));
  inst.nonpositive = (params) => inst.check(_lte(0, params));
  inst.multipleOf = (value, params) => inst.check(_multipleOf(value, params));
  inst.step = (value, params) => inst.check(_multipleOf(value, params));
  inst.finite = () => inst;
  const bag = inst._zod.bag;
  inst.minValue = Math.max(bag.minimum ?? Number.NEGATIVE_INFINITY, bag.exclusiveMinimum ?? Number.NEGATIVE_INFINITY) ?? null;
  inst.maxValue = Math.min(bag.maximum ?? Number.POSITIVE_INFINITY, bag.exclusiveMaximum ?? Number.POSITIVE_INFINITY) ?? null;
  inst.isInt = (bag.format ?? "").includes("int") || Number.isSafeInteger(bag.multipleOf ?? 0.5);
  inst.isFinite = true;
  inst.format = bag.format ?? null;
});
function number2(params) {
  return _number(ZodNumber, params);
}
var ZodNumberFormat = /* @__PURE__ */ $constructor("ZodNumberFormat", (inst, def) => {
  $ZodNumberFormat.init(inst, def);
  ZodNumber.init(inst, def);
});
function int(params) {
  return _int(ZodNumberFormat, params);
}
var ZodBoolean = /* @__PURE__ */ $constructor("ZodBoolean", (inst, def) => {
  $ZodBoolean.init(inst, def);
  ZodType.init(inst, def);
});
function boolean2(params) {
  return _boolean(ZodBoolean, params);
}
var ZodNull = /* @__PURE__ */ $constructor("ZodNull", (inst, def) => {
  $ZodNull.init(inst, def);
  ZodType.init(inst, def);
});
function _null3(params) {
  return _null2(ZodNull, params);
}
var ZodUnknown = /* @__PURE__ */ $constructor("ZodUnknown", (inst, def) => {
  $ZodUnknown.init(inst, def);
  ZodType.init(inst, def);
});
function unknown() {
  return _unknown(ZodUnknown);
}
var ZodNever = /* @__PURE__ */ $constructor("ZodNever", (inst, def) => {
  $ZodNever.init(inst, def);
  ZodType.init(inst, def);
});
function never(params) {
  return _never(ZodNever, params);
}
var ZodArray = /* @__PURE__ */ $constructor("ZodArray", (inst, def) => {
  $ZodArray.init(inst, def);
  ZodType.init(inst, def);
  inst.element = def.element;
  inst.min = (minLength, params) => inst.check(_minLength(minLength, params));
  inst.nonempty = (params) => inst.check(_minLength(1, params));
  inst.max = (maxLength, params) => inst.check(_maxLength(maxLength, params));
  inst.length = (len, params) => inst.check(_length(len, params));
  inst.unwrap = () => inst.element;
});
function array(element, params) {
  return _array(ZodArray, element, params);
}
var ZodObject = /* @__PURE__ */ $constructor("ZodObject", (inst, def) => {
  $ZodObject.init(inst, def);
  ZodType.init(inst, def);
  util_exports.defineLazy(inst, "shape", () => def.shape);
  inst.keyof = () => _enum(Object.keys(inst._zod.def.shape));
  inst.catchall = (catchall) => inst.clone({ ...inst._zod.def, catchall });
  inst.passthrough = () => inst.clone({ ...inst._zod.def, catchall: unknown() });
  inst.loose = () => inst.clone({ ...inst._zod.def, catchall: unknown() });
  inst.strict = () => inst.clone({ ...inst._zod.def, catchall: never() });
  inst.strip = () => inst.clone({ ...inst._zod.def, catchall: void 0 });
  inst.extend = (incoming) => {
    return util_exports.extend(inst, incoming);
  };
  inst.merge = (other) => util_exports.merge(inst, other);
  inst.pick = (mask) => util_exports.pick(inst, mask);
  inst.omit = (mask) => util_exports.omit(inst, mask);
  inst.partial = (...args) => util_exports.partial(ZodOptional, inst, args[0]);
  inst.required = (...args) => util_exports.required(ZodNonOptional, inst, args[0]);
});
function object(shape, params) {
  const def = {
    type: "object",
    get shape() {
      util_exports.assignProp(this, "shape", { ...shape });
      return this.shape;
    },
    ...util_exports.normalizeParams(params)
  };
  return new ZodObject(def);
}
function looseObject(shape, params) {
  return new ZodObject({
    type: "object",
    get shape() {
      util_exports.assignProp(this, "shape", { ...shape });
      return this.shape;
    },
    catchall: unknown(),
    ...util_exports.normalizeParams(params)
  });
}
var ZodUnion = /* @__PURE__ */ $constructor("ZodUnion", (inst, def) => {
  $ZodUnion.init(inst, def);
  ZodType.init(inst, def);
  inst.options = def.options;
});
function union(options, params) {
  return new ZodUnion({
    type: "union",
    options,
    ...util_exports.normalizeParams(params)
  });
}
var ZodIntersection = /* @__PURE__ */ $constructor("ZodIntersection", (inst, def) => {
  $ZodIntersection.init(inst, def);
  ZodType.init(inst, def);
});
function intersection(left, right) {
  return new ZodIntersection({
    type: "intersection",
    left,
    right
  });
}
var ZodRecord = /* @__PURE__ */ $constructor("ZodRecord", (inst, def) => {
  $ZodRecord.init(inst, def);
  ZodType.init(inst, def);
  inst.keyType = def.keyType;
  inst.valueType = def.valueType;
});
function record(keyType, valueType, params) {
  return new ZodRecord({
    type: "record",
    keyType,
    valueType,
    ...util_exports.normalizeParams(params)
  });
}
var ZodEnum = /* @__PURE__ */ $constructor("ZodEnum", (inst, def) => {
  $ZodEnum.init(inst, def);
  ZodType.init(inst, def);
  inst.enum = def.entries;
  inst.options = Object.values(def.entries);
  const keys = new Set(Object.keys(def.entries));
  inst.extract = (values, params) => {
    const newEntries = {};
    for (const value of values) {
      if (keys.has(value)) {
        newEntries[value] = def.entries[value];
      } else
        throw new Error(`Key ${value} not found in enum`);
    }
    return new ZodEnum({
      ...def,
      checks: [],
      ...util_exports.normalizeParams(params),
      entries: newEntries
    });
  };
  inst.exclude = (values, params) => {
    const newEntries = { ...def.entries };
    for (const value of values) {
      if (keys.has(value)) {
        delete newEntries[value];
      } else
        throw new Error(`Key ${value} not found in enum`);
    }
    return new ZodEnum({
      ...def,
      checks: [],
      ...util_exports.normalizeParams(params),
      entries: newEntries
    });
  };
});
function _enum(values, params) {
  const entries = Array.isArray(values) ? Object.fromEntries(values.map((v) => [v, v])) : values;
  return new ZodEnum({
    type: "enum",
    entries,
    ...util_exports.normalizeParams(params)
  });
}
var ZodLiteral = /* @__PURE__ */ $constructor("ZodLiteral", (inst, def) => {
  $ZodLiteral.init(inst, def);
  ZodType.init(inst, def);
  inst.values = new Set(def.values);
  Object.defineProperty(inst, "value", {
    get() {
      if (def.values.length > 1) {
        throw new Error("This schema contains multiple valid literal values. Use `.values` instead.");
      }
      return def.values[0];
    }
  });
});
function literal(value, params) {
  return new ZodLiteral({
    type: "literal",
    values: Array.isArray(value) ? value : [value],
    ...util_exports.normalizeParams(params)
  });
}
var ZodTransform = /* @__PURE__ */ $constructor("ZodTransform", (inst, def) => {
  $ZodTransform.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.parse = (payload, _ctx) => {
    payload.addIssue = (issue2) => {
      if (typeof issue2 === "string") {
        payload.issues.push(util_exports.issue(issue2, payload.value, def));
      } else {
        const _issue = issue2;
        if (_issue.fatal)
          _issue.continue = false;
        _issue.code ?? (_issue.code = "custom");
        _issue.input ?? (_issue.input = payload.value);
        _issue.inst ?? (_issue.inst = inst);
        _issue.continue ?? (_issue.continue = true);
        payload.issues.push(util_exports.issue(_issue));
      }
    };
    const output2 = def.transform(payload.value, payload);
    if (output2 instanceof Promise) {
      return output2.then((output3) => {
        payload.value = output3;
        return payload;
      });
    }
    payload.value = output2;
    return payload;
  };
});
function transform(fn) {
  return new ZodTransform({
    type: "transform",
    transform: fn
  });
}
var ZodOptional = /* @__PURE__ */ $constructor("ZodOptional", (inst, def) => {
  $ZodOptional.init(inst, def);
  ZodType.init(inst, def);
  inst.unwrap = () => inst._zod.def.innerType;
});
function optional(innerType) {
  return new ZodOptional({
    type: "optional",
    innerType
  });
}
var ZodNullable = /* @__PURE__ */ $constructor("ZodNullable", (inst, def) => {
  $ZodNullable.init(inst, def);
  ZodType.init(inst, def);
  inst.unwrap = () => inst._zod.def.innerType;
});
function nullable(innerType) {
  return new ZodNullable({
    type: "nullable",
    innerType
  });
}
var ZodDefault = /* @__PURE__ */ $constructor("ZodDefault", (inst, def) => {
  $ZodDefault.init(inst, def);
  ZodType.init(inst, def);
  inst.unwrap = () => inst._zod.def.innerType;
  inst.removeDefault = inst.unwrap;
});
function _default(innerType, defaultValue) {
  return new ZodDefault({
    type: "default",
    innerType,
    get defaultValue() {
      return typeof defaultValue === "function" ? defaultValue() : defaultValue;
    }
  });
}
var ZodPrefault = /* @__PURE__ */ $constructor("ZodPrefault", (inst, def) => {
  $ZodPrefault.init(inst, def);
  ZodType.init(inst, def);
  inst.unwrap = () => inst._zod.def.innerType;
});
function prefault(innerType, defaultValue) {
  return new ZodPrefault({
    type: "prefault",
    innerType,
    get defaultValue() {
      return typeof defaultValue === "function" ? defaultValue() : defaultValue;
    }
  });
}
var ZodNonOptional = /* @__PURE__ */ $constructor("ZodNonOptional", (inst, def) => {
  $ZodNonOptional.init(inst, def);
  ZodType.init(inst, def);
  inst.unwrap = () => inst._zod.def.innerType;
});
function nonoptional(innerType, params) {
  return new ZodNonOptional({
    type: "nonoptional",
    innerType,
    ...util_exports.normalizeParams(params)
  });
}
var ZodCatch = /* @__PURE__ */ $constructor("ZodCatch", (inst, def) => {
  $ZodCatch.init(inst, def);
  ZodType.init(inst, def);
  inst.unwrap = () => inst._zod.def.innerType;
  inst.removeCatch = inst.unwrap;
});
function _catch(innerType, catchValue) {
  return new ZodCatch({
    type: "catch",
    innerType,
    catchValue: typeof catchValue === "function" ? catchValue : () => catchValue
  });
}
var ZodPipe = /* @__PURE__ */ $constructor("ZodPipe", (inst, def) => {
  $ZodPipe.init(inst, def);
  ZodType.init(inst, def);
  inst.in = def.in;
  inst.out = def.out;
});
function pipe(in_, out) {
  return new ZodPipe({
    type: "pipe",
    in: in_,
    out
    // ...util.normalizeParams(params),
  });
}
var ZodReadonly = /* @__PURE__ */ $constructor("ZodReadonly", (inst, def) => {
  $ZodReadonly.init(inst, def);
  ZodType.init(inst, def);
});
function readonly(innerType) {
  return new ZodReadonly({
    type: "readonly",
    innerType
  });
}
var ZodCustom = /* @__PURE__ */ $constructor("ZodCustom", (inst, def) => {
  $ZodCustom.init(inst, def);
  ZodType.init(inst, def);
});
function check(fn) {
  const ch = new $ZodCheck({
    check: "custom"
    // ...util.normalizeParams(params),
  });
  ch._zod.check = fn;
  return ch;
}
function refine(fn, _params = {}) {
  return _refine(ZodCustom, fn, _params);
}
function superRefine(fn) {
  const ch = check((payload) => {
    payload.addIssue = (issue2) => {
      if (typeof issue2 === "string") {
        payload.issues.push(util_exports.issue(issue2, payload.value, ch._zod.def));
      } else {
        const _issue = issue2;
        if (_issue.fatal)
          _issue.continue = false;
        _issue.code ?? (_issue.code = "custom");
        _issue.input ?? (_issue.input = payload.value);
        _issue.inst ?? (_issue.inst = ch);
        _issue.continue ?? (_issue.continue = !ch._zod.def.abort);
        payload.issues.push(util_exports.issue(_issue));
      }
    };
    return fn(payload.value, payload);
  });
  return ch;
}
function preprocess(fn, schema) {
  return pipe(transform(fn), schema);
}

// node_modules/zod/v4/classic/external.js
config(en_default());

// node_modules/@agentclientprotocol/sdk/dist/core/schema-deserialize.js
var skippedItem = Symbol("skippedItem");
function parseNested(schema, value, context) {
  const result = schema["~standard"].validate(value);
  if (result instanceof Promise) {
    result.catch(() => {
    });
    return schema.parse(value);
  }
  if (!result.issues)
    return result.value;
  for (const issue2 of result.issues) {
    context.addIssue({ ...issue2, input: value });
  }
  return NEVER;
}
function defaultOnError(schema, fallback) {
  return schema.catch(fallback);
}
function requiredDefaultOnError(schema, fallback) {
  const schemaWithCatch = schema.catch(fallback);
  return unknown().transform((value, context) => {
    if (value !== void 0)
      return schemaWithCatch.parse(value);
    context.addIssue({
      code: "custom",
      message: "Required value is missing"
    });
    return NEVER;
  });
}
function stringTag(value, key) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return void 0;
  }
  const tag = value[key];
  return typeof tag === "string" ? tag : void 0;
}
function excludeKnownTags(schema, key, knownTags) {
  return schema.superRefine((value, context) => {
    const tag = stringTag(value, key);
    if (tag !== void 0 && knownTags.includes(tag)) {
      context.addIssue({
        code: "custom",
        path: [key],
        message: `${key} ${JSON.stringify(tag)} is reserved by a known variant, but the value does not match that variant's schema`
      });
    }
  });
}
function literalTag(option, key) {
  if (option instanceof ZodIntersection) {
    return literalTag(option.def.left, key) ?? literalTag(option.def.right, key);
  }
  if (option instanceof ZodObject) {
    const field = option.shape[key];
    if (field instanceof ZodLiteral)
      return field.value;
  }
  return void 0;
}
function selectOptionsByTag(schema, key) {
  if (!(schema instanceof ZodUnion))
    return () => schema;
  const { options } = schema;
  const tags = options.map((option) => literalTag(option, key));
  const optionsFor = (tag) => union(options.filter((_, index) => tags[index] === void 0 || tags[index] === tag));
  const byTag = /* @__PURE__ */ new Map();
  for (const tag of tags) {
    if (tag !== void 0)
      byTag.set(tag, optionsFor(tag));
  }
  const untagged = optionsFor(void 0);
  return (tag) => tag === void 0 ? schema : byTag.get(tag) ?? untagged;
}
function preserveCustomPayload(schema, key, knownTags) {
  const selectOptions = selectOptionsByTag(schema, key);
  return unknown().transform((value, context) => {
    const tag = stringTag(value, key);
    const parsed = parseNested(selectOptions(tag), value, context);
    if (parsed === NEVER)
      return NEVER;
    const output2 = parsed;
    if (tag !== void 0 && !knownTags.includes(tag)) {
      const raw = value;
      for (const [property, rawValue] of Object.entries(raw)) {
        if (property === "__proto__")
          continue;
        if (!Object.hasOwn(output2, property))
          output2[property] = rawValue;
      }
    }
    return output2;
  });
}
function defaultOnErrorOptionalStringTag(schema, key) {
  return preprocess((value) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }
    const record5 = value;
    const tag = record5[key];
    if (tag === void 0 || tag === null || typeof tag === "string") {
      return value;
    }
    const normalized = { ...record5 };
    delete normalized[key];
    return normalized;
  }, schema);
}
function vecSkipError(itemSchema) {
  return array(itemSchema.catch(skippedItem)).transform((items) => items.filter((item) => item !== skippedItem));
}
function defaultOnNull(schema, empty) {
  return preprocess((value) => value === null ? empty() : value, schema);
}
function wideInt() {
  return number2().refine(Number.isInteger, {
    error: "Invalid input: expected int, received number"
  });
}
function forbidKeys(schema, keys) {
  return unknown().transform((value, context) => {
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      const record5 = value;
      const present = keys.filter((key) => Object.hasOwn(record5, key) && record5[key] !== void 0);
      if (present.length > 0) {
        for (const key of present) {
          context.addIssue({
            code: "custom",
            path: [key],
            message: `\`${key}\` is not allowed here`
          });
        }
        return NEVER;
      }
    }
    return parseNested(schema, value, context);
  });
}
function untaggedFallback(schema, key, rule) {
  return unknown().transform((value, context) => {
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      const tag = value[key];
      const rejected = "reserved" in rule ? typeof tag === "string" && rule.reserved.includes(tag) : tag !== void 0 && !(typeof tag === "string" && rule.allowed.includes(tag));
      if (rejected) {
        context.addIssue({
          code: "custom",
          path: [key],
          message: "reserved" in rule ? `${key} ${JSON.stringify(tag)} is reserved by another variant, but the value does not match that variant's schema` : `${key} ${JSON.stringify(tag)} does not select this variant: omit it or use one of ${JSON.stringify(rule.allowed)}`
        });
        return NEVER;
      }
    }
    return parseNested(schema, value, context);
  });
}
function requireCompanionKey(schema, key, companion) {
  return schema.superRefine((value, context) => {
    if (stringTag(value, key) === void 0)
      return;
    if (stringTag(value, companion) !== void 0)
      return;
    context.addIssue({
      code: "custom",
      path: [companion],
      message: `\`${companion}\` is required when \`${key}\` is present`
    });
  });
}
function exactlyOneByRequiredKeys(options, requiredKeys) {
  if (options.length !== requiredKeys.length) {
    throw new Error("exactlyOneByRequiredKeys: options/keys length mismatch");
  }
  const expected = requiredKeys.map((keys) => keys.map((key) => `\`${key}\``).join(" + ")).join(" or ");
  return unknown().transform((value, context) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      context.addIssue({
        code: "invalid_type",
        expected: "object",
        input: value
      });
      return NEVER;
    }
    const record5 = value;
    const candidates = requiredKeys.flatMap((keys, index) => keys.every((key) => Object.hasOwn(record5, key) && record5[key] !== void 0) ? [index] : []);
    if (candidates.length !== 1) {
      context.addIssue({
        code: "custom",
        message: `Expected exactly one of ${expected}, found ${candidates.length}`
      });
      return NEVER;
    }
    return parseNested(options[candidates[0]], value, context);
  });
}

// node_modules/@agentclientprotocol/sdk/dist/v1/unstable/schema/zod.gen.js
var zRequestId = union([wideInt(), string2()]).nullable();
var zSessionId = string2();
var zWriteTextFileRequest = object({
  sessionId: zSessionId,
  path: string2(),
  content: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zReadTextFileRequest = object({
  sessionId: zSessionId,
  path: string2(),
  line: int().gte(0).max(4294967295, {
    error: "Invalid value: Expected uint32 to be <= 4294967295"
  }).nullish(),
  limit: int().gte(0).max(4294967295, {
    error: "Invalid value: Expected uint32 to be <= 4294967295"
  }).nullish(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zToolCallId = string2();
var zToolKind = union([
  literal("read"),
  literal("edit"),
  literal("delete"),
  literal("move"),
  literal("search"),
  literal("execute"),
  literal("think"),
  literal("fetch"),
  literal("switch_mode"),
  literal("other")
]);
var zToolCallStatus = union([
  literal("pending"),
  literal("in_progress"),
  literal("completed"),
  literal("failed")
]);
var zRole = union([literal("assistant"), literal("user")]);
var zAnnotations = object({
  audience: defaultOnError(vecSkipError(zRole).nullish(), () => void 0),
  lastModified: defaultOnError(string2().nullish(), () => void 0),
  priority: defaultOnError(number2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zTextContent = object({
  annotations: defaultOnError(zAnnotations.nullish(), () => void 0),
  text: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zImageContent = object({
  annotations: defaultOnError(zAnnotations.nullish(), () => void 0),
  data: string2(),
  mimeType: string2(),
  uri: defaultOnError(string2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAudioContent = object({
  annotations: defaultOnError(zAnnotations.nullish(), () => void 0),
  data: string2(),
  mimeType: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zResourceLink = object({
  annotations: defaultOnError(zAnnotations.nullish(), () => void 0),
  description: defaultOnError(string2().nullish(), () => void 0),
  mimeType: defaultOnError(string2().nullish(), () => void 0),
  name: string2(),
  size: defaultOnError(wideInt().nullish(), () => void 0),
  title: defaultOnError(string2().nullish(), () => void 0),
  uri: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zTextResourceContents = object({
  mimeType: defaultOnError(string2().nullish(), () => void 0),
  text: string2(),
  uri: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zBlobResourceContents = object({
  blob: string2(),
  mimeType: defaultOnError(string2().nullish(), () => void 0),
  uri: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zEmbeddedResourceResource = union([
  zTextResourceContents,
  zBlobResourceContents
]);
var zEmbeddedResource = object({
  annotations: defaultOnError(zAnnotations.nullish(), () => void 0),
  resource: zEmbeddedResourceResource,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zContentBlock = union([
  zTextContent.and(object({
    type: literal("text")
  })),
  zImageContent.and(object({
    type: literal("image")
  })),
  zAudioContent.and(object({
    type: literal("audio")
  })),
  zResourceLink.and(object({
    type: literal("resource_link")
  })),
  zEmbeddedResource.and(object({
    type: literal("resource")
  }))
]);
var zContent = object({
  content: zContentBlock,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zDiff = object({
  path: string2(),
  oldText: defaultOnError(string2().nullish(), () => void 0),
  newText: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zTerminalId = string2();
var zTerminal = object({
  terminalId: zTerminalId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionReference = object({
  sessionId: zSessionId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zToolCallContent = union([
  zContent.and(object({
    type: literal("content")
  })),
  zDiff.and(object({
    type: literal("diff")
  })),
  zTerminal.and(object({
    type: literal("terminal")
  })),
  zSessionReference.and(object({
    type: literal("session")
  }))
]);
var zToolCallLocation = object({
  path: string2(),
  line: defaultOnError(int().gte(0).max(4294967295, {
    error: "Invalid value: Expected uint32 to be <= 4294967295"
  }).nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zToolCallUpdate = object({
  toolCallId: zToolCallId,
  kind: defaultOnError(zToolKind.nullish(), () => void 0),
  status: defaultOnError(zToolCallStatus.nullish(), () => void 0),
  title: defaultOnError(string2().nullish(), () => void 0),
  name: defaultOnError(string2().nullish(), () => void 0),
  content: defaultOnError(vecSkipError(zToolCallContent).nullish(), () => void 0),
  locations: defaultOnError(vecSkipError(zToolCallLocation).nullish(), () => void 0),
  rawInput: defaultOnError(unknown().optional(), () => void 0),
  rawOutput: defaultOnError(unknown().optional(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPermissionOptionId = string2();
var zPermissionOptionKind = union([
  literal("allow_once"),
  literal("allow_always"),
  literal("reject_once"),
  literal("reject_always")
]);
var zPermissionOption = object({
  optionId: zPermissionOptionId,
  name: string2(),
  kind: zPermissionOptionKind,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zRequestPermissionRequest = object({
  sessionId: zSessionId,
  toolCall: zToolCallUpdate,
  options: array(zPermissionOption),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zEnvVariable = object({
  name: string2(),
  value: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCreateTerminalRequest = object({
  sessionId: zSessionId,
  command: string2(),
  args: defaultOnNull(array(string2()), () => []).optional(),
  env: defaultOnNull(array(zEnvVariable), () => []).optional(),
  cwd: string2().nullish(),
  outputByteLimit: wideInt().gte(0).nullish(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zTerminalOutputRequest = object({
  sessionId: zSessionId,
  terminalId: zTerminalId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zReleaseTerminalRequest = object({
  sessionId: zSessionId,
  terminalId: zTerminalId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zWaitForTerminalExitRequest = object({
  sessionId: zSessionId,
  terminalId: zTerminalId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zKillTerminalRequest = object({
  sessionId: zSessionId,
  terminalId: zTerminalId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zElicitationSessionScope = object({
  sessionId: zSessionId,
  toolCallId: defaultOnError(zToolCallId.nullish(), () => void 0)
});
var zElicitationRequestScope = object({
  requestId: zRequestId
});
var zElicitationSchemaType = literal("object");
var zStringFormat = union([
  literal("email"),
  literal("uri"),
  literal("date"),
  literal("date-time")
]);
var zEnumOption = object({
  const: string2(),
  title: string2(),
  description: defaultOnError(string2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zStringPropertySchema = object({
  title: defaultOnError(string2().nullish(), () => void 0),
  description: defaultOnError(string2().nullish(), () => void 0),
  minLength: int().gte(0).max(4294967295, {
    error: "Invalid value: Expected uint32 to be <= 4294967295"
  }).nullish(),
  maxLength: int().gte(0).max(4294967295, {
    error: "Invalid value: Expected uint32 to be <= 4294967295"
  }).nullish(),
  pattern: string2().nullish(),
  format: zStringFormat.nullish(),
  default: defaultOnError(string2().nullish(), () => void 0),
  enum: array(string2()).nullish(),
  oneOf: array(zEnumOption).nullish(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zNumberPropertySchema = object({
  title: defaultOnError(string2().nullish(), () => void 0),
  description: defaultOnError(string2().nullish(), () => void 0),
  minimum: number2().nullish(),
  maximum: number2().nullish(),
  default: defaultOnError(number2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zIntegerPropertySchema = object({
  title: defaultOnError(string2().nullish(), () => void 0),
  description: defaultOnError(string2().nullish(), () => void 0),
  minimum: wideInt().nullish(),
  maximum: wideInt().nullish(),
  default: defaultOnError(wideInt().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zBooleanPropertySchema = object({
  title: defaultOnError(string2().nullish(), () => void 0),
  description: defaultOnError(string2().nullish(), () => void 0),
  default: defaultOnError(boolean2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zStringMultiSelectItems = object({
  enum: array(string2()),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zTitledMultiSelectItems = object({
  anyOf: array(zEnumOption),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zMultiSelectItems = preserveCustomPayload(union([
  zStringMultiSelectItems.and(object({
    type: literal("string")
  })),
  excludeKnownTags(object({
    type: string2()
  }), "type", ["string"]),
  zTitledMultiSelectItems
]), "type", ["string"]);
var zMultiSelectPropertySchema = object({
  title: defaultOnError(string2().nullish(), () => void 0),
  description: defaultOnError(string2().nullish(), () => void 0),
  minItems: wideInt().gte(0).nullish(),
  maxItems: wideInt().gte(0).nullish(),
  items: zMultiSelectItems,
  default: defaultOnError(vecSkipError(string2()).nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zElicitationPropertySchema = preserveCustomPayload(union([
  zStringPropertySchema.and(object({
    type: literal("string")
  })),
  zNumberPropertySchema.and(object({
    type: literal("number")
  })),
  zIntegerPropertySchema.and(object({
    type: literal("integer")
  })),
  zBooleanPropertySchema.and(object({
    type: literal("boolean")
  })),
  zMultiSelectPropertySchema.and(object({
    type: literal("array")
  })),
  excludeKnownTags(object({
    type: string2()
  }), "type", ["array", "boolean", "integer", "number", "string"])
]), "type", ["array", "boolean", "integer", "number", "string"]);
var zElicitationSchema = object({
  type: defaultOnError(zElicitationSchemaType.optional().default("object"), () => "object"),
  title: defaultOnError(string2().nullish(), () => void 0),
  properties: record(string2(), zElicitationPropertySchema).optional().default({}),
  required: array(string2()).nullish(),
  description: defaultOnError(string2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zElicitationFormMode = intersection(union([zElicitationSessionScope, zElicitationRequestScope]), object({
  requestedSchema: zElicitationSchema
}));
var zElicitationId = string2();
var zElicitationUrlMode = intersection(union([zElicitationSessionScope, zElicitationRequestScope]), object({
  elicitationId: zElicitationId,
  url: url()
}));
var zCreateElicitationRequest = preserveCustomPayload(intersection(union([
  zElicitationFormMode.and(object({
    mode: literal("form")
  })),
  zElicitationUrlMode.and(object({
    mode: literal("url")
  })),
  excludeKnownTags(intersection(union([zElicitationSessionScope, zElicitationRequestScope]), object({
    mode: string2()
  })), "mode", ["form", "url"])
]), object({
  message: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
})), "mode", ["form", "url"]);
var zMcpServerAcpId = string2();
var zMcpRequestId = string2();
var zMessageMcpRequest = requireCompanionKey(object({
  serverId: zMcpServerAcpId,
  requestId: zMcpRequestId,
  method: string2(),
  params: record(string2(), unknown()).nullish(),
  sessionId: zSessionId.nullish(),
  toolCallId: defaultOnError(zToolCallId.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
}), "toolCallId", "sessionId");
var zExtRequest = unknown();
var zAgentRequest = object({
  id: zRequestId,
  method: string2(),
  params: union([
    zWriteTextFileRequest,
    zReadTextFileRequest,
    zRequestPermissionRequest,
    zCreateTerminalRequest,
    zTerminalOutputRequest,
    zReleaseTerminalRequest,
    zWaitForTerminalExitRequest,
    zKillTerminalRequest,
    zCreateElicitationRequest,
    zMessageMcpRequest,
    zExtRequest
  ]).nullish()
});
var zProtocolVersion = int().gte(0).lte(65535);
var zPromptCapabilities = object({
  image: defaultOnError(boolean2().optional().default(false), () => false),
  audio: defaultOnError(boolean2().optional().default(false), () => false),
  embeddedContext: defaultOnError(boolean2().optional().default(false), () => false),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zMcpCapabilities = object({
  http: defaultOnError(boolean2().optional().default(false), () => false),
  sse: defaultOnError(boolean2().optional().default(false), () => false),
  acp: defaultOnError(boolean2().optional().default(false), () => false),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionListCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionDeleteCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionAdditionalDirectoriesCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionSystemPromptOverrideCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionSystemPromptModeCapabilities = object({
  override: defaultOnError(zSessionSystemPromptOverrideCapabilities.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionSystemPromptCapabilities = object({
  mode: defaultOnError(zSessionSystemPromptModeCapabilities.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionForkCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionArchiveCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionStatusCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionOptionsCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionTitleCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionResumeCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionCloseCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionCapabilities = object({
  list: defaultOnError(zSessionListCapabilities.nullish(), () => void 0),
  delete: defaultOnError(zSessionDeleteCapabilities.nullish(), () => void 0),
  additionalDirectories: defaultOnError(zSessionAdditionalDirectoriesCapabilities.nullish(), () => void 0),
  systemPrompt: defaultOnError(zSessionSystemPromptCapabilities.nullish(), () => void 0),
  fork: defaultOnError(zSessionForkCapabilities.nullish(), () => void 0),
  archive: defaultOnError(zSessionArchiveCapabilities.nullish(), () => void 0),
  status: defaultOnError(zSessionStatusCapabilities.nullish(), () => void 0),
  options: defaultOnError(zSessionOptionsCapabilities.nullish(), () => void 0),
  title: defaultOnError(zSessionTitleCapabilities.nullish(), () => void 0),
  resume: defaultOnError(zSessionResumeCapabilities.nullish(), () => void 0),
  close: defaultOnError(zSessionCloseCapabilities.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAuthStatusCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zLogoutCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAgentAuthCapabilities = object({
  status: defaultOnError(zAuthStatusCapabilities.nullish(), () => void 0),
  logout: defaultOnError(zLogoutCapabilities.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zProvidersCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zQuotaCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAgentCapabilities = object({
  loadSession: defaultOnError(boolean2().optional().default(false), () => false),
  promptCapabilities: defaultOnError(zPromptCapabilities.optional().default({
    image: false,
    audio: false,
    embeddedContext: false
  }), () => ({
    image: false,
    audio: false,
    embeddedContext: false
  })),
  mcpCapabilities: defaultOnError(zMcpCapabilities.optional().default({
    http: false,
    sse: false,
    acp: false
  }), () => ({
    http: false,
    sse: false,
    acp: false
  })),
  sessionCapabilities: defaultOnError(zSessionCapabilities.optional().default({}), () => ({})),
  auth: defaultOnError(zAgentAuthCapabilities.optional().default({}), () => ({})),
  providers: defaultOnError(zProvidersCapabilities.nullish(), () => void 0),
  quota: defaultOnError(zQuotaCapabilities.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAuthMethodId = string2();
var zAuthMethodTerminal = object({
  id: zAuthMethodId,
  name: string2(),
  description: defaultOnError(string2().nullish(), () => void 0),
  args: defaultOnNull(array(string2()), () => []).optional(),
  env: defaultOnNull(record(string2(), string2()), () => ({})).optional(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAuthMethodAgent = object({
  id: zAuthMethodId,
  name: string2(),
  description: defaultOnError(string2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAuthMethod = union([
  zAuthMethodTerminal.and(object({
    type: literal("terminal")
  })),
  zAuthMethodAgent
]);
var zImplementation = object({
  name: string2(),
  title: defaultOnError(string2().nullish(), () => void 0),
  version: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zInitializeResponse = object({
  protocolVersion: zProtocolVersion,
  agentCapabilities: defaultOnError(zAgentCapabilities.optional().default({
    loadSession: false,
    promptCapabilities: {
      image: false,
      audio: false,
      embeddedContext: false
    },
    mcpCapabilities: {
      http: false,
      sse: false,
      acp: false
    },
    sessionCapabilities: {},
    auth: {}
  }), () => ({
    loadSession: false,
    promptCapabilities: {
      image: false,
      audio: false,
      embeddedContext: false
    },
    mcpCapabilities: {
      http: false,
      sse: false,
      acp: false
    },
    sessionCapabilities: {},
    auth: {}
  })),
  authMethods: defaultOnError(vecSkipError(zAuthMethod).optional().default([]), () => []),
  agentInfo: defaultOnError(zImplementation.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAuthenticateResponse = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zProviderId = string2();
var zLlmProtocol = union([
  literal("anthropic"),
  literal("openai"),
  literal("azure"),
  literal("vertex"),
  literal("bedrock"),
  string2()
]);
var zProviderCurrentConfig = object({
  apiType: zLlmProtocol,
  baseUrl: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zProviderInfo = object({
  providerId: zProviderId,
  supported: requiredDefaultOnError(vecSkipError(zLlmProtocol), () => []),
  required: boolean2(),
  current: zProviderCurrentConfig.nullish(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zListProvidersResponse = object({
  providers: array(zProviderInfo),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSetProviderResponse = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zDisableProviderResponse = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zLogoutResponse = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAuthState = union([
  literal("authenticated"),
  literal("unauthenticated"),
  literal("not_required"),
  literal("unknown"),
  string2()
]);
var zAuthAccount = object({
  label: string2(),
  description: defaultOnError(string2().nullish(), () => void 0),
  active: defaultOnError(boolean2().nullish(), () => void 0),
  name: defaultOnError(string2().nullish(), () => void 0),
  email: defaultOnError(string2().nullish(), () => void 0),
  organization: defaultOnError(string2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAuthStatusResponse = object({
  state: zAuthState,
  accounts: defaultOnError(vecSkipError(zAuthAccount).optional(), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zQuotaPoolId = string2();
var zQuotaPoolState = union([
  literal("available"),
  literal("exhausted"),
  literal("unavailable"),
  string2()
]);
var zQuotaMeterId = string2();
var zQuotaMeterStatus = union([
  literal("ok"),
  literal("warning"),
  literal("exceeded"),
  string2()
]);
var zQuotaMeter = object({
  meterId: zQuotaMeterId,
  label: defaultOnError(string2().nullish(), () => void 0),
  usedPercent: defaultOnError(number2().nullish(), () => void 0),
  used: defaultOnError(number2().nullish(), () => void 0),
  limit: defaultOnError(number2().nullish(), () => void 0),
  remaining: defaultOnError(number2().nullish(), () => void 0),
  unit: defaultOnError(string2().nullish(), () => void 0),
  window: defaultOnError(string2().nullish(), () => void 0),
  resetsAt: defaultOnError(iso_exports.datetime({ offset: true }).nullish(), () => void 0),
  status: defaultOnError(zQuotaMeterStatus.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zQuotaPool = object({
  poolId: zQuotaPoolId,
  label: defaultOnError(string2().nullish(), () => void 0),
  description: defaultOnError(string2().nullish(), () => void 0),
  url: defaultOnError(url().nullish(), () => void 0),
  state: defaultOnError(zQuotaPoolState.nullish(), () => void 0),
  meters: requiredDefaultOnError(vecSkipError(zQuotaMeter), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zQuotaStatusResponse = object({
  pools: requiredDefaultOnError(vecSkipError(zQuotaPool), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionModeId = string2();
var zSessionMode = object({
  id: zSessionModeId,
  name: string2(),
  description: defaultOnError(string2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionModeState = object({
  currentModeId: zSessionModeId,
  availableModes: requiredDefaultOnError(vecSkipError(zSessionMode), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionConfigId = string2();
var zSessionConfigOptionCategory = union([
  literal("mode"),
  literal("model"),
  literal("model_config"),
  literal("speed"),
  literal("thought_level"),
  string2()
]);
var zSessionConfigValueId = string2();
var zSessionConfigSelectOption = object({
  value: zSessionConfigValueId,
  name: string2(),
  description: defaultOnError(string2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionConfigGroupId = string2();
var zSessionConfigSelectGroup = object({
  group: zSessionConfigGroupId,
  name: string2(),
  options: requiredDefaultOnError(vecSkipError(zSessionConfigSelectOption), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionConfigSelectOptions = union([
  array(zSessionConfigSelectOption),
  array(zSessionConfigSelectGroup)
]);
var zSessionConfigSelect = object({
  currentValue: zSessionConfigValueId,
  options: zSessionConfigSelectOptions
});
var zSessionConfigBoolean = object({
  currentValue: boolean2()
});
var zSessionConfigOption = intersection(union([
  zSessionConfigSelect.and(object({
    type: literal("select")
  })),
  zSessionConfigBoolean.and(object({
    type: literal("boolean")
  }))
]), object({
  id: zSessionConfigId,
  name: string2(),
  description: defaultOnError(string2().nullish(), () => void 0),
  category: defaultOnError(zSessionConfigOptionCategory.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
}));
var zNewSessionResponse = object({
  sessionId: zSessionId,
  modes: defaultOnError(zSessionModeState.nullish(), () => void 0),
  configOptions: defaultOnError(vecSkipError(zSessionConfigOption).nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zLoadSessionResponse = object({
  modes: defaultOnError(zSessionModeState.nullish(), () => void 0),
  configOptions: defaultOnError(vecSkipError(zSessionConfigOption).nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionInfo = object({
  sessionId: zSessionId,
  cwd: string2(),
  additionalDirectories: defaultOnError(vecSkipError(string2()).optional(), () => []),
  title: defaultOnError(string2().nullish(), () => void 0),
  updatedAt: defaultOnError(string2().nullish(), () => void 0),
  archived: defaultOnError(boolean2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zListSessionsResponse = object({
  sessions: requiredDefaultOnError(vecSkipError(zSessionInfo), () => []),
  nextCursor: defaultOnError(string2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zDeleteSessionResponse = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zForkSessionResponse = object({
  sessionId: zSessionId,
  modes: defaultOnError(zSessionModeState.nullish(), () => void 0),
  configOptions: defaultOnError(vecSkipError(zSessionConfigOption).nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zRewindSessionResponse = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zArchiveSessionResponse = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zUnarchiveSessionResponse = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionStatus = union([
  literal("open"),
  literal("saved"),
  string2()
]);
var zSessionStatusResponse = object({
  status: zSessionStatus,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionOptionsResponse = object({
  modes: defaultOnError(zSessionModeState.nullish(), () => void 0),
  configOptions: defaultOnError(vecSkipError(zSessionConfigOption).nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSetSessionTitleResponse = object({
  title: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zResumeSessionResponse = object({
  modes: defaultOnError(zSessionModeState.nullish(), () => void 0),
  configOptions: defaultOnError(vecSkipError(zSessionConfigOption).nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCloseSessionResponse = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSetSessionModeResponse = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSetSessionConfigOptionResponse = object({
  configOptions: requiredDefaultOnError(vecSkipError(zSessionConfigOption), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zStopReason = union([
  literal("end_turn"),
  literal("max_tokens"),
  literal("max_turn_requests"),
  literal("refusal"),
  literal("cancelled")
]);
var zUsage = object({
  totalTokens: wideInt().gte(0),
  inputTokens: wideInt().gte(0),
  outputTokens: wideInt().gte(0),
  thoughtTokens: defaultOnError(wideInt().gte(0).nullish(), () => void 0),
  cachedReadTokens: defaultOnError(wideInt().gte(0).nullish(), () => void 0),
  cachedWriteTokens: defaultOnError(wideInt().gte(0).nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPromptResponse = object({
  stopReason: zStopReason,
  usage: defaultOnError(zUsage.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zExtResponse = unknown();
var zErrorCode = union([
  literal(-32700),
  literal(-32600),
  literal(-32601),
  literal(-32602),
  literal(-32603),
  literal(-32800),
  literal(-32e3),
  literal(-32002),
  literal(-32003),
  literal(-32004),
  int().min(-2147483648, {
    error: "Invalid value: Expected int32 to be >= -2147483648"
  }).max(2147483647, {
    error: "Invalid value: Expected int32 to be <= 2147483647"
  })
]);
var zError = object({
  code: zErrorCode,
  message: string2(),
  data: defaultOnError(unknown().optional(), () => void 0)
});
var zAgentResponse = union([
  object({
    id: zRequestId,
    result: union([
      zInitializeResponse,
      zAuthenticateResponse,
      zListProvidersResponse,
      zSetProviderResponse,
      zDisableProviderResponse,
      zLogoutResponse,
      zAuthStatusResponse,
      zQuotaStatusResponse,
      zNewSessionResponse,
      zLoadSessionResponse,
      zListSessionsResponse,
      zDeleteSessionResponse,
      zForkSessionResponse,
      zRewindSessionResponse,
      zArchiveSessionResponse,
      zUnarchiveSessionResponse,
      zSessionStatusResponse,
      zSessionOptionsResponse,
      zSetSessionTitleResponse,
      zResumeSessionResponse,
      zCloseSessionResponse,
      zSetSessionModeResponse,
      zSetSessionConfigOptionResponse,
      zPromptResponse,
      zExtResponse
    ])
  }),
  object({
    id: zRequestId,
    error: zError
  })
]);
var zMessageId = string2();
var zContentChunk = object({
  content: zContentBlock,
  messageId: defaultOnError(zMessageId.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zToolCall = object({
  toolCallId: zToolCallId,
  title: string2(),
  name: defaultOnError(string2().nullish(), () => void 0),
  kind: defaultOnError(zToolKind.optional(), () => void 0),
  status: defaultOnError(zToolCallStatus.optional(), () => void 0),
  content: defaultOnError(vecSkipError(zToolCallContent).optional(), () => []),
  locations: defaultOnError(vecSkipError(zToolCallLocation).optional(), () => []),
  rawInput: defaultOnError(unknown().optional(), () => void 0),
  rawOutput: defaultOnError(unknown().optional(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPlanEntryPriority = union([
  literal("high"),
  literal("medium"),
  literal("low")
]);
var zPlanEntryStatus = union([
  literal("pending"),
  literal("in_progress"),
  literal("completed")
]);
var zPlanEntry = object({
  content: string2(),
  priority: zPlanEntryPriority,
  status: zPlanEntryStatus,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPlan = object({
  entries: requiredDefaultOnError(vecSkipError(zPlanEntry), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPlanId = string2();
var zPlanItems = object({
  planId: zPlanId,
  entries: requiredDefaultOnError(vecSkipError(zPlanEntry), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPlanMarkdown = object({
  planId: zPlanId,
  content: string2(),
  path: defaultOnError(string2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPlanUpdateContent = union([
  zPlanItems.and(object({
    type: literal("items")
  })),
  zPlanMarkdown.and(object({
    type: literal("markdown")
  }))
]);
var zPlanUpdate = object({
  plan: zPlanUpdateContent,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPlanRemoved = object({
  planId: zPlanId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zUnstructuredCommandInput = object({
  hint: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAvailableCommandInput = zUnstructuredCommandInput;
var zAvailableCommand = object({
  name: string2(),
  description: string2(),
  input: defaultOnError(zAvailableCommandInput.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAvailableCommandsUpdate = object({
  availableCommands: requiredDefaultOnError(vecSkipError(zAvailableCommand), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCurrentModeUpdate = object({
  currentModeId: zSessionModeId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zConfigOptionUpdate = object({
  configOptions: requiredDefaultOnError(vecSkipError(zSessionConfigOption), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionInfoUpdate = object({
  title: defaultOnError(string2().nullish(), () => void 0),
  updatedAt: defaultOnError(string2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCost = object({
  amount: number2(),
  currency: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zUsageUpdate = object({
  used: wideInt().gte(0),
  size: wideInt().gte(0),
  cost: defaultOnError(zCost.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zNoticeSeverity = union([
  literal("info"),
  literal("warning"),
  literal("error"),
  string2()
]);
var zNotice = object({
  severity: zNoticeSeverity,
  title: string2().min(1),
  description: defaultOnError(string2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCompactionId = string2();
var zCompactionStatus = union([
  literal("in_progress"),
  literal("completed"),
  literal("failed"),
  literal("cancelled"),
  string2()
]);
var zCompactionUpdate = object({
  compactionId: zCompactionId,
  status: zCompactionStatus,
  summary: defaultOnError(vecSkipError(zContentBlock).nullish(), () => void 0),
  error: defaultOnError(string2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCompactionSummaryChunk = object({
  compactionId: zCompactionId,
  content: zContentBlock,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPromptSuggestion = object({
  prompt: array(zContentBlock).min(1),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPromptSuggestionsUpdate = object({
  suggestions: vecSkipError(zPromptSuggestion),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCursorId = string2();
var zCursorForkCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCursorRewindCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCursorCapabilities = object({
  fork: defaultOnError(zCursorForkCapabilities.nullish(), () => void 0),
  rewind: defaultOnError(zCursorRewindCapabilities.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCursorAnchorPosition = union([
  literal("before"),
  literal("after"),
  string2()
]);
var zCursorMessageAnchor = object({
  messageId: zMessageId,
  position: zCursorAnchorPosition,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCursorToolCallAnchor = object({
  toolCallId: zToolCallId,
  position: zCursorAnchorPosition,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCursorCompactionAnchor = object({
  compactionId: zCompactionId,
  position: zCursorAnchorPosition,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCursorAnchor = preserveCustomPayload(union([
  zCursorMessageAnchor.and(object({
    type: literal("user_message")
  })),
  zCursorMessageAnchor.and(object({
    type: literal("agent_message")
  })),
  zCursorMessageAnchor.and(object({
    type: literal("agent_thought")
  })),
  zCursorMessageAnchor.and(object({
    type: literal("session_message")
  })),
  zCursorToolCallAnchor.and(object({
    type: literal("tool_call")
  })),
  zCursorCompactionAnchor.and(object({
    type: literal("compaction")
  })),
  excludeKnownTags(object({
    type: string2()
  }), "type", [
    "agent_message",
    "agent_thought",
    "compaction",
    "session_message",
    "tool_call",
    "user_message"
  ])
]), "type", [
  "agent_message",
  "agent_thought",
  "compaction",
  "session_message",
  "tool_call",
  "user_message"
]);
var zCursorUpdate = object({
  cursorId: zCursorId,
  capabilities: defaultOnError(zCursorCapabilities.nullish(), () => void 0),
  anchor: zCursorAnchor.nullish(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionRewound = object({
  cursorId: zCursorId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionCancelCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSubagentSessionCapabilities = object({
  cancel: defaultOnError(zSessionCancelCapabilities.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zRunningStateUpdate = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zErrorStopReason = object({
  error: defaultOnError(zError.nullish(), () => void 0)
});
var zIdleStateUpdate = defaultOnErrorOptionalStringTag(preserveCustomPayload(intersection(union([
  object({
    stopReason: literal("end_turn")
  }),
  object({
    stopReason: literal("max_tokens")
  }),
  object({
    stopReason: literal("max_turn_requests")
  }),
  object({
    stopReason: literal("refusal")
  }),
  object({
    stopReason: literal("cancelled")
  }),
  zErrorStopReason.and(object({
    stopReason: literal("error")
  })),
  excludeKnownTags(object({
    stopReason: string2()
  }), "stopReason", [
    "cancelled",
    "end_turn",
    "error",
    "max_tokens",
    "max_turn_requests",
    "refusal"
  ]),
  object({
    stopReason: _null3().optional()
  })
]), object({
  usage: defaultOnError(zUsage.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0),
  stopReason: defaultOnError(string2().nullish(), () => void 0)
})), "stopReason", [
  "cancelled",
  "end_turn",
  "error",
  "max_tokens",
  "max_turn_requests",
  "refusal"
]), "stopReason");
var zRequiresActionStateUpdate = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zUnknownStateUpdate = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zStateUpdate = preserveCustomPayload(union([
  zRunningStateUpdate.and(object({
    state: literal("running")
  })),
  zIdleStateUpdate.and(object({
    state: literal("idle")
  })),
  zRequiresActionStateUpdate.and(object({
    state: literal("requires_action")
  })),
  zUnknownStateUpdate.and(object({
    state: literal("unknown")
  })),
  excludeKnownTags(object({
    state: string2()
  }), "state", ["idle", "requires_action", "running", "unknown"])
]), "state", ["idle", "requires_action", "running", "unknown"]);
var zSubagentUpdate = object({
  sessionId: zSessionId,
  title: defaultOnError(string2().nullish(), () => void 0),
  description: defaultOnError(string2().nullish(), () => void 0),
  capabilities: defaultOnError(zSubagentSessionCapabilities.nullish(), () => void 0),
  state: defaultOnError(zStateUpdate.nullish(), () => void 0),
  cwd: string2().nullish(),
  additionalDirectories: array(string2()).nullish(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionMessage = object({
  messageId: zMessageId,
  senderSessionId: defaultOnError(zSessionId.nullish(), () => void 0),
  recipientSessionId: defaultOnError(zSessionId.nullish(), () => void 0),
  senderMessageId: defaultOnError(zMessageId.nullish(), () => void 0),
  recipientMessageId: defaultOnError(zMessageId.nullish(), () => void 0),
  content: defaultOnError(vecSkipError(zContentBlock).nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionMessageChunk = object({
  messageId: zMessageId,
  content: zContentBlock,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionUpdate = union([
  zContentChunk.and(object({
    sessionUpdate: literal("user_message_chunk")
  })),
  zContentChunk.and(object({
    sessionUpdate: literal("agent_message_chunk")
  })),
  zContentChunk.and(object({
    sessionUpdate: literal("agent_thought_chunk")
  })),
  zToolCall.and(object({
    sessionUpdate: literal("tool_call")
  })),
  zToolCallUpdate.and(object({
    sessionUpdate: literal("tool_call_update")
  })),
  zPlan.and(object({
    sessionUpdate: literal("plan")
  })),
  zPlanUpdate.and(object({
    sessionUpdate: literal("plan_update")
  })),
  zPlanRemoved.and(object({
    sessionUpdate: literal("plan_removed")
  })),
  zAvailableCommandsUpdate.and(object({
    sessionUpdate: literal("available_commands_update")
  })),
  zCurrentModeUpdate.and(object({
    sessionUpdate: literal("current_mode_update")
  })),
  zConfigOptionUpdate.and(object({
    sessionUpdate: literal("config_option_update")
  })),
  zSessionInfoUpdate.and(object({
    sessionUpdate: literal("session_info_update")
  })),
  zUsageUpdate.and(object({
    sessionUpdate: literal("usage_update")
  })),
  zNotice.and(object({
    sessionUpdate: literal("notice")
  })),
  zCompactionUpdate.and(object({
    sessionUpdate: literal("compaction_update")
  })),
  zCompactionSummaryChunk.and(object({
    sessionUpdate: literal("compaction_summary_chunk")
  })),
  zPromptSuggestionsUpdate.and(object({
    sessionUpdate: literal("prompt_suggestions_update")
  })),
  zCursorUpdate.and(object({
    sessionUpdate: literal("cursor_update")
  })),
  zSessionRewound.and(object({
    sessionUpdate: literal("session_rewound")
  })),
  zSubagentUpdate.and(object({
    sessionUpdate: literal("subagent_update")
  })),
  zSessionMessage.and(object({
    sessionUpdate: literal("session_message")
  })),
  zSessionMessageChunk.and(object({
    sessionUpdate: literal("session_message_chunk")
  }))
]);
var zSessionNotification = object({
  sessionId: zSessionId,
  update: zSessionUpdate,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCompleteElicitationNotification = object({
  elicitationId: zElicitationId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAuthStatusUpdateNotification = object({
  state: zAuthState,
  accounts: defaultOnError(vecSkipError(zAuthAccount).optional(), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zQuotaStatusUpdateNotification = object({
  pools: requiredDefaultOnError(vecSkipError(zQuotaPool), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zExtNotification = unknown();
var zAgentNotification = object({
  method: string2(),
  params: union([
    zSessionNotification,
    zCompleteElicitationNotification,
    zAuthStatusUpdateNotification,
    zQuotaStatusUpdateNotification,
    zExtNotification
  ]).nullish()
});
var zFileSystemCapabilities = object({
  readTextFile: defaultOnError(boolean2().optional().default(false), () => false),
  writeTextFile: defaultOnError(boolean2().optional().default(false), () => false),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCompactionCapabilities = record(string2(), unknown());
var zBooleanConfigOptionCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionConfigOptionsCapabilities = object({
  boolean: defaultOnError(zBooleanConfigOptionCapabilities.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zNoticeCapabilities = record(string2(), unknown());
var zPromptSuggestionsImageCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPromptSuggestionsAudioCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPromptSuggestionsEmbeddedContextCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPromptSuggestionsCapabilities = object({
  image: defaultOnError(zPromptSuggestionsImageCapabilities.nullish(), () => void 0),
  audio: defaultOnError(zPromptSuggestionsAudioCapabilities.nullish(), () => void 0),
  embeddedContext: defaultOnError(zPromptSuggestionsEmbeddedContextCapabilities.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionCursorsCapabilities = record(string2(), unknown());
var zSessionRewindCapabilities = record(string2(), unknown());
var zClientSessionCapabilities = object({
  compaction: defaultOnError(zCompactionCapabilities.nullish(), () => void 0),
  configOptions: defaultOnError(zSessionConfigOptionsCapabilities.nullish(), () => void 0),
  notices: defaultOnError(zNoticeCapabilities.nullish(), () => void 0),
  promptSuggestions: defaultOnError(zPromptSuggestionsCapabilities.nullish(), () => void 0),
  cursors: defaultOnError(zSessionCursorsCapabilities.nullish(), () => void 0),
  rewind: defaultOnError(zSessionRewindCapabilities.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSubagentCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPlanCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAuthCapabilities = object({
  terminal: defaultOnError(boolean2().optional().default(false), () => false),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zElicitationFormCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zElicitationUrlCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zElicitationCapabilities = object({
  form: defaultOnError(zElicitationFormCapabilities.nullish(), () => void 0),
  url: defaultOnError(zElicitationUrlCapabilities.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zClientCapabilities = object({
  fs: defaultOnError(zFileSystemCapabilities.optional().default({ readTextFile: false, writeTextFile: false }), () => ({ readTextFile: false, writeTextFile: false })),
  terminal: defaultOnError(boolean2().optional().default(false), () => false),
  session: defaultOnError(zClientSessionCapabilities.nullish(), () => void 0),
  subagents: defaultOnError(zSubagentCapabilities.nullish(), () => void 0),
  plan: defaultOnError(zPlanCapabilities.nullish(), () => void 0),
  auth: defaultOnError(zAuthCapabilities.optional().default({ terminal: false }), () => ({ terminal: false })),
  elicitation: defaultOnError(zElicitationCapabilities.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zInitializeRequest = object({
  protocolVersion: zProtocolVersion,
  clientCapabilities: defaultOnError(zClientCapabilities.optional().default({
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
    auth: { terminal: false }
  }), () => ({
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
    auth: { terminal: false }
  })),
  clientInfo: defaultOnError(zImplementation.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAuthenticateRequest = object({
  methodId: zAuthMethodId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zListProvidersRequest = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSetProviderRequest = object({
  providerId: zProviderId,
  apiType: zLlmProtocol,
  baseUrl: string2(),
  headers: record(string2(), string2()).optional(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zDisableProviderRequest = object({
  providerId: zProviderId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zLogoutRequest = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAuthStatusRequest = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zQuotaStatusRequest = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zHttpHeader = object({
  name: string2(),
  value: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zMcpServerHttp = object({
  name: string2(),
  url: string2(),
  headers: defaultOnNull(array(zHttpHeader), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zMcpServerSse = object({
  name: string2(),
  url: string2(),
  headers: defaultOnNull(array(zHttpHeader), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zMcpServerAcp = object({
  name: string2(),
  serverId: zMcpServerAcpId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zMcpServerStdio = object({
  name: string2(),
  command: string2(),
  args: defaultOnNull(array(string2()), () => []),
  env: defaultOnNull(array(zEnvVariable), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zMcpServer = union([
  zMcpServerHttp.and(object({
    type: literal("http")
  })),
  zMcpServerSse.and(object({
    type: literal("sse")
  })),
  zMcpServerAcp.and(object({
    type: literal("acp")
  })),
  untaggedFallback(zMcpServerStdio, "type", { allowed: ["stdio"] })
]);
var zSystemPromptMode = union([
  literal("append"),
  literal("override"),
  string2()
]);
var zSystemPrompt = object({
  mode: zSystemPromptMode,
  content: array(zContentBlock),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zInitialSessionConfigOption = intersection(union([
  object({
    type: literal("boolean"),
    value: boolean2()
  }),
  untaggedFallback(object({
    value: zSessionConfigValueId
  }), "type", { reserved: ["boolean"] })
]), object({
  configId: zSessionConfigId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
}));
var zNewSessionRequest = object({
  cwd: string2(),
  additionalDirectories: defaultOnNull(array(string2()), () => []).optional(),
  mcpServers: defaultOnNull(array(zMcpServer), () => []),
  systemPrompt: zSystemPrompt.nullish(),
  configOptions: defaultOnNull(array(zInitialSessionConfigOption), () => []).optional(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zLoadSessionRequest = object({
  mcpServers: defaultOnNull(array(zMcpServer), () => []),
  cwd: string2(),
  additionalDirectories: defaultOnNull(array(string2()), () => []).optional(),
  sessionId: zSessionId,
  systemPrompt: zSystemPrompt.nullish(),
  configOptions: defaultOnNull(array(zInitialSessionConfigOption), () => []).optional(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionArchiveFilter = union([
  literal("exclude"),
  literal("include"),
  literal("only"),
  string2()
]);
var zListSessionsRequest = object({
  cwd: string2().nullish(),
  cursor: string2().nullish(),
  archived: zSessionArchiveFilter.nullish(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zDeleteSessionRequest = object({
  sessionId: zSessionId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zForkSessionRequest = object({
  sessionId: zSessionId,
  cursorId: zCursorId.nullish(),
  cwd: string2(),
  additionalDirectories: defaultOnNull(array(string2()), () => []).optional(),
  mcpServers: defaultOnNull(array(zMcpServer), () => []).optional(),
  systemPrompt: zSystemPrompt.nullish(),
  configOptions: defaultOnNull(array(zInitialSessionConfigOption), () => []).optional(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zRewindSessionRequest = object({
  sessionId: zSessionId,
  cursorId: zCursorId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zArchiveSessionRequest = object({
  sessionId: zSessionId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zUnarchiveSessionRequest = object({
  sessionId: zSessionId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionStatusRequest = object({
  sessionId: zSessionId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionOptionsRequest = object({
  cwd: string2(),
  additionalDirectories: defaultOnNull(array(string2()), () => []).optional(),
  sessionId: zSessionId.nullish(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSetSessionTitleRequest = object({
  sessionId: zSessionId,
  title: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zResumeSessionRequest = object({
  sessionId: zSessionId,
  cwd: string2(),
  additionalDirectories: defaultOnNull(array(string2()), () => []).optional(),
  mcpServers: defaultOnNull(array(zMcpServer), () => []).optional(),
  systemPrompt: zSystemPrompt.nullish(),
  configOptions: defaultOnNull(array(zInitialSessionConfigOption), () => []).optional(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCloseSessionRequest = object({
  sessionId: zSessionId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSetSessionModeRequest = object({
  sessionId: zSessionId,
  modeId: zSessionModeId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSetSessionConfigOptionRequest = intersection(union([
  object({
    type: literal("boolean"),
    value: boolean2()
  }),
  untaggedFallback(object({
    value: zSessionConfigValueId
  }), "type", { reserved: ["boolean"] })
]), object({
  sessionId: zSessionId,
  configId: zSessionConfigId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
}));
var zPromptRequest = object({
  sessionId: zSessionId,
  prompt: array(zContentBlock),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zClientRequest = object({
  id: zRequestId,
  method: string2(),
  params: union([
    zInitializeRequest,
    zAuthenticateRequest,
    zListProvidersRequest,
    zSetProviderRequest,
    zDisableProviderRequest,
    zLogoutRequest,
    zAuthStatusRequest,
    zQuotaStatusRequest,
    zNewSessionRequest,
    zLoadSessionRequest,
    zListSessionsRequest,
    zDeleteSessionRequest,
    zForkSessionRequest,
    zRewindSessionRequest,
    zArchiveSessionRequest,
    zUnarchiveSessionRequest,
    zSessionStatusRequest,
    zSessionOptionsRequest,
    zSetSessionTitleRequest,
    zResumeSessionRequest,
    zCloseSessionRequest,
    zSetSessionModeRequest,
    zSetSessionConfigOptionRequest,
    zPromptRequest,
    zExtRequest
  ]).nullish()
});
var zWriteTextFileResponse = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zReadTextFileResponse = object({
  content: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSelectedPermissionOutcome = object({
  optionId: zPermissionOptionId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zRequestPermissionOutcome = union([
  object({
    outcome: literal("cancelled")
  }),
  zSelectedPermissionOutcome.and(object({
    outcome: literal("selected")
  }))
]);
var zRequestPermissionResponse = object({
  outcome: zRequestPermissionOutcome,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCreateTerminalResponse = object({
  terminalId: zTerminalId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zTerminalExitStatus = object({
  exitCode: defaultOnError(int().gte(0).max(4294967295, {
    error: "Invalid value: Expected uint32 to be <= 4294967295"
  }).nullish(), () => void 0),
  signal: defaultOnError(string2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zTerminalOutputResponse = object({
  output: string2(),
  truncated: boolean2(),
  exitStatus: defaultOnError(zTerminalExitStatus.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zReleaseTerminalResponse = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zWaitForTerminalExitResponse = object({
  exitCode: defaultOnError(int().gte(0).max(4294967295, {
    error: "Invalid value: Expected uint32 to be <= 4294967295"
  }).nullish(), () => void 0),
  signal: defaultOnError(string2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zKillTerminalResponse = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zElicitationContentValue = union([
  string2(),
  wideInt(),
  number2(),
  boolean2(),
  array(string2())
]);
var zElicitationAcceptAction = object({
  content: record(string2(), zElicitationContentValue).nullish()
});
var zCreateElicitationResponse = preserveCustomPayload(intersection(union([
  zElicitationAcceptAction.and(object({
    action: literal("accept")
  })),
  object({
    action: literal("decline")
  }),
  object({
    action: literal("cancel")
  }),
  excludeKnownTags(object({
    action: string2()
  }), "action", ["accept", "cancel", "decline"])
]), object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
})), "action", ["accept", "cancel", "decline"]);
var zMcpError = looseObject({
  code: int().min(-2147483648, {
    error: "Invalid value: Expected int32 to be >= -2147483648"
  }).max(2147483647, {
    error: "Invalid value: Expected int32 to be <= 2147483647"
  }),
  message: string2(),
  data: unknown().optional()
});
var zMessageMcpResponse = union([
  object({
    result: unknown(),
    _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
  }),
  object({
    error: zMcpError,
    _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
  })
]);
var zClientResponse = union([
  object({
    id: zRequestId,
    result: union([
      zWriteTextFileResponse,
      zReadTextFileResponse,
      zRequestPermissionResponse,
      zCreateTerminalResponse,
      zTerminalOutputResponse,
      zReleaseTerminalResponse,
      zWaitForTerminalExitResponse,
      zKillTerminalResponse,
      zCreateElicitationResponse,
      zMessageMcpResponse,
      zExtResponse
    ])
  }),
  object({
    id: zRequestId,
    error: zError
  })
]);
var zCancelNotification = object({
  sessionId: zSessionId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zMessageMcpNotification = object({
  serverId: zMcpServerAcpId,
  requestId: zMcpRequestId,
  method: string2(),
  params: record(string2(), unknown()).nullish(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zClientNotification = object({
  method: string2(),
  params: union([zCancelNotification, zMessageMcpNotification, zExtNotification]).nullish()
});
var zCancelRequestNotification = object({
  requestId: zRequestId,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zInitializeProxyRequest = zInitializeRequest;
var zProxySuccessorRequest = object({
  method: string2(),
  params: unknown().optional(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zProxyRequest = object({
  id: zRequestId,
  method: string2(),
  params: union([zInitializeProxyRequest, zProxySuccessorRequest]).nullish()
});
var zInitializeProxyResponse = zInitializeResponse;
var zProxySuccessorResponse = unknown();
var zProxyResponse = union([
  object({
    id: zRequestId,
    result: union([zInitializeProxyResponse, zProxySuccessorResponse])
  }),
  object({
    id: zRequestId,
    error: zError
  })
]);
var zProxySuccessorNotification = object({
  method: string2(),
  params: unknown().optional(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zProxyNotification = object({
  method: string2(),
  params: zProxySuccessorNotification.nullish()
});

// node_modules/@agentclientprotocol/sdk/dist/core/app-handlers.js
function parseParams(parser, params) {
  if (!parser) {
    return params;
  }
  if (typeof parser === "function") {
    return parser(params);
  }
  return parser.parse(params);
}
function sharedParamsParser(parser) {
  const results = /* @__PURE__ */ new WeakMap();
  return {
    /** Parses the params and shares the result with `parse`. */
    parseAndShare(params) {
      const result = parser.parse(params);
      results.set(params, result);
      return result;
    },
    /**
     * Returns the result shared for the params, or parses them when there is
     * none.
     */
    parse(params) {
      return results.get(params) ?? parser.parse(params);
    }
  };
}
function registerAppRequest(builder, spec, context, handler, serializeResponse, lifecycle) {
  const handle = async (params, responder, cx, method) => {
    try {
      const response = await handler(context(params, cx, responder.signal, responder.id, method));
      const sentResponse = serializeResponse ? serializeResponse(response) : response;
      lifecycle?.beforeResponse(params, sentResponse, cx);
      await responder.respond(sentResponse);
    } catch (error2) {
      lifecycle?.onError(cx, error2);
      throw error2;
    }
  };
  if (spec.method === "*") {
    builder.withFallbackHandler({
      handleMessage: async (message, cx) => {
        if (message.kind !== "request")
          return Handled.no(message);
        await handle(message.params, message.responder, cx, message.method);
        return Handled.yes();
      }
    });
  } else {
    builder.onReceiveRequest(spec.method, (params) => parseParams(spec.params, params), (params, responder, cx) => handle(params, responder, cx, spec.method));
  }
}
function registerAppNotification(builder, spec, context, handler) {
  if (spec.method === "*") {
    builder.withFallbackHandler({
      handleMessage: async (message, cx) => {
        if (message.kind !== "notification")
          return Handled.no(message);
        await handler(context(message.params, cx, cx.signal, message.method));
        return Handled.yes();
      }
    });
  } else {
    builder.onReceiveNotification(spec.method, (params) => parseParams(spec.params, params), (params, cx) => handler(context(params, cx, cx.signal, spec.method)));
  }
}

// node_modules/@agentclientprotocol/sdk/dist/core/connection-access.js
var connectionContextOf = Symbol("connectionContextOf");
function connectionOf(context) {
  return context[connectionContextOf]();
}

// node_modules/@agentclientprotocol/sdk/dist/v1/bindings.js
var initializedConnections = /* @__PURE__ */ new WeakSet();
function agentInitializationGate(enabled) {
  return {
    handleMessage(message, cx) {
      if (message.kind !== "request" || !enabled() || initializedConnections.has(cx)) {
        return Handled.no(message);
      }
      if (message.method !== AGENT_METHODS.initialize) {
        return message.responder.respondWithError(RequestError.invalidRequest(void 0, `ACP connection must be initialized before '${message.method}'`)).then(() => Handled.yes());
      }
      const { responder } = message;
      return Handled.no({
        ...message,
        responder: new RequestResponder(responder.id, (result) => {
          if ("result" in result) {
            initializedConnections.add(cx);
          }
          return responder.respondWithResult(result);
        }, responder.signal)
      });
    },
    describe: () => "agent-initialization"
  };
}
function emptyObjectResponse(response) {
  return response ?? {};
}
function isStream(value) {
  return typeof value === "object" && value !== null && "readable" in value && "writable" in value;
}
function memoryStreamPair() {
  const leftToRight = new TransformStream();
  const rightToLeft = new TransformStream();
  return [
    {
      readable: rightToLeft.readable,
      writable: leftToRight.writable
    },
    {
      readable: leftToRight.readable,
      writable: rightToLeft.writable
    }
  ];
}
var startActiveSession = Symbol("startActiveSession");
var AcpContext = class {
  cx;
  currentRequestId;
  /** @internal */
  constructor(cx, currentRequestId) {
    this.cx = cx;
    this.currentRequestId = currentRequestId;
  }
  /**
   * JSON-RPC id of the request currently being handled.
   *
   * This is `undefined` for notification handlers and for contexts created
   * outside an inbound request, such as `connect(...)` and `connectWith(...)`.
   */
  get requestId() {
    return this.currentRequestId;
  }
  /** @internal */
  get connectionContext() {
    return this.cx;
  }
  /** @hidden SDK helpers use this to identify the connection. */
  [connectionContextOf]() {
    return this.cx;
  }
  /** @internal */
  sendRequest(method, params, mapResponse, options) {
    return this.cx.sendRequest(method, params, mapResponse, options);
  }
  /** @internal */
  sendNotification(method, params) {
    return this.cx.sendNotification(method, params);
  }
  /** @internal */
  addDynamicHandler(handler) {
    return this.cx.addDynamicHandler(handler);
  }
};
var AgentContext = class _AgentContext extends AcpContext {
  constructor(cx, requestId) {
    super(cx, requestId);
  }
  /** @internal */
  static create(cx, requestId) {
    return new _AgentContext(cx, requestId);
  }
  /**
   * Executes a command in a new client terminal.
   *
   * Returns a handle for reading output, waiting for exit, killing the command,
   * and releasing the terminal. Check the client's terminal capability first.
   * Use `await using` or call `release()` when finished.
   */
  async createTerminal(params, options) {
    const response = await this.request(CLIENT_METHODS.terminal_create, params, options);
    return TerminalHandle.create(response.terminalId, params.sessionId, this.connectionContext);
  }
  request(method, params, options) {
    const spec = clientRequestSpecsByMethod[method];
    return this.sendRequest(method, params, spec?.mapResponse, options);
  }
  notify(method, params) {
    return this.sendNotification(method, params);
  }
};
var ClientContext = class _ClientContext extends AcpContext {
  constructor(cx, requestId) {
    super(cx, requestId);
  }
  /** @internal */
  static create(cx, requestId) {
    return new _ClientContext(cx, requestId);
  }
  /** @internal */
  [startActiveSession](params, options) {
    return this.sendRequest(AGENT_METHODS.session_new, params, (response) => this.attachSession(response), options);
  }
  buildSession(cwdOrRequest) {
    if (typeof cwdOrRequest === "string") {
      return SessionBuilder.create(this, {
        cwd: cwdOrRequest,
        mcpServers: []
      });
    }
    return SessionBuilder.create(this, cwdOrRequest);
  }
  /**
   * Builds active-session helpers around a `session/new` response.
   */
  attachSession(response) {
    const updates = new AsyncQueue();
    const closeSignal = this.connectionContext.signal;
    const failUpdatesOnClose = () => {
      updates.fail(closeSignal.reason ?? new Error("ACP connection closed"));
    };
    if (closeSignal.aborted) {
      failUpdatesOnClose();
    } else {
      closeSignal.addEventListener("abort", failUpdatesOnClose);
    }
    const sessionRegistration = sessionUpdateRouter(this.connectionContext).attach(response, updates);
    const closeRegistration = new HandlerRegistration(() => {
      closeSignal.removeEventListener("abort", failUpdatesOnClose);
    });
    return ActiveSession.create(this, response, updates, [
      sessionRegistration,
      closeRegistration
    ]);
  }
  request(method, params, options) {
    const spec = agentRequestSpecsByMethod[method];
    return treatSessionNotFoundAsSuccess(method, this.sendRequest(method, params, spec?.mapResponse, options), () => spec?.mapResponse ? spec.mapResponse({}) : {});
  }
  notify(method, params) {
    return this.sendNotification(method, params);
  }
};
var AcpConnectionHandle = class {
  connection;
  constructor(connection) {
    this.connection = connection;
  }
  get signal() {
    return this.connection.signal;
  }
  get closed() {
    return this.connection.closed;
  }
  close(error2) {
    this.connection.close(error2);
  }
};
var AgentConnectionHandle = class extends AcpConnectionHandle {
  connectHandlers;
  client;
  didStartConnectHandlers = false;
  constructor(connection, connectHandlers = []) {
    super(connection);
    this.connectHandlers = connectHandlers;
    this.client = AgentContext.create(connection.getContext());
  }
  /** @internal */
  startConnectHandlers() {
    if (this.didStartConnectHandlers) {
      return;
    }
    this.didStartConnectHandlers = true;
    runConnectHandlers(this, this.connectHandlers);
  }
};
var ClientConnectionHandle = class extends AcpConnectionHandle {
  connectHandlers;
  agent;
  didStartConnectHandlers = false;
  constructor(connection, connectHandlers = []) {
    super(connection);
    this.connectHandlers = connectHandlers;
    this.agent = ClientContext.create(connection.getContext());
  }
  /** @internal */
  startConnectHandlers() {
    if (this.didStartConnectHandlers) {
      return;
    }
    this.didStartConnectHandlers = true;
    runConnectHandlers(this, this.connectHandlers);
  }
};
function agentConnection(connection, connectHandlers = []) {
  return new AgentConnectionHandle(connection, connectHandlers);
}
function clientConnection(connection, connectHandlers = []) {
  return new ClientConnectionHandle(connection, connectHandlers);
}
var AsyncQueue = class {
  values = [];
  waiters = [];
  failed = false;
  failure;
  enqueue(value) {
    if (this.failed) {
      return;
    }
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter.resolve(value);
    } else {
      this.values.push({ kind: "value", value });
    }
  }
  reject(error2) {
    if (this.failed) {
      return;
    }
    if (this.waiters.length > 0) {
      for (const waiter of this.waiters.splice(0)) {
        waiter.reject(error2);
      }
      return;
    }
    this.values.push({ kind: "error", error: error2 });
  }
  clearErrors() {
    this.values = this.values.filter((entry) => entry.kind === "value");
  }
  fail(error2) {
    if (this.failed) {
      return;
    }
    this.failed = true;
    this.failure = error2;
    for (const waiter of this.waiters.splice(0)) {
      waiter.reject(error2);
    }
  }
  next() {
    if (this.values.length > 0) {
      const entry = this.values.shift();
      if (entry.kind === "error") {
        return Promise.reject(entry.error);
      }
      return Promise.resolve(entry.value);
    }
    if (this.failed) {
      return Promise.reject(this.failure);
    }
    return new Promise((resolve8, reject) => {
      this.waiters.push({ resolve: resolve8, reject });
    });
  }
};
function cloneNewSessionRequest(request) {
  return {
    ...request,
    additionalDirectories: request.additionalDirectories ? [...request.additionalDirectories] : void 0,
    mcpServers: [...request.mcpServers]
  };
}
var SessionBuilder = class _SessionBuilder {
  cx;
  request;
  constructor(cx, request) {
    this.cx = cx;
    this.request = cloneNewSessionRequest(request);
  }
  /** @internal */
  static create(cx, request) {
    return new _SessionBuilder(cx, request);
  }
  /**
   * Returns the `session/new` request that will be sent.
   *
   * The returned object is a defensive copy, so mutating it does not change the
   * builder.
   */
  toRequest() {
    return cloneNewSessionRequest(this.request);
  }
  /**
   * Replaces the additional workspace roots for this session.
   *
   * `additionalDirectories` expand the session's file-system scope without
   * changing `cwd`. Each path should be absolute.
   */
  withAdditionalDirectories(additionalDirectories) {
    this.request = {
      ...this.request,
      additionalDirectories: [...additionalDirectories]
    };
    return this;
  }
  /**
   * Adds one MCP server to the `session/new` request.
   */
  withMcpServer(mcpServer) {
    this.request = {
      ...this.request,
      mcpServers: [...this.request.mcpServers, mcpServer]
    };
    return this;
  }
  /**
   * Starts the session and returns an `ActiveSession` for prompting and reading
   * updates.
   *
   * Call `dispose()` on the returned session when you no longer need update
   * routing, or use `withSession(...)` to scope disposal automatically.
   */
  async start(options) {
    return this.cx[startActiveSession](this.toRequest(), options);
  }
  /**
   * Starts the session, runs `op`, and disposes the active-session update
   * routing when `op` finishes or throws.
   */
  async withSession(op) {
    const session = await this.start();
    try {
      return await op(session);
    } finally {
      session.dispose();
    }
  }
};
var ActiveSession = class _ActiveSession {
  cx;
  sessionResponse;
  updates;
  registrations;
  constructor(cx, sessionResponse2, updates, registrations) {
    this.cx = cx;
    this.sessionResponse = sessionResponse2;
    this.updates = updates;
    this.registrations = registrations;
  }
  /** @internal */
  static create(cx, sessionResponse2, updates, registrations) {
    return new _ActiveSession(cx, sessionResponse2, updates, registrations);
  }
  /**
   * Session ID returned by `session/new`.
   */
  get sessionId() {
    return this.sessionResponse.sessionId;
  }
  /**
   * Mode state returned when the session was created, if the agent provided it.
   */
  get modes() {
    return this.sessionResponse.modes;
  }
  /**
   * Metadata returned when the session was created.
   */
  get meta() {
    return this.sessionResponse._meta;
  }
  /**
   * Full response returned by `session/new`.
   */
  get newSessionResponse() {
    return this.sessionResponse;
  }
  /**
   * Sends a prompt to this session.
   *
   * Strings are converted to one text content block. A single content block is
   * wrapped in an array. The returned promise resolves with the final
   * `PromptResponse`, and the same completion is also queued as a `stop`
   * message for `nextUpdate()`.
   */
  prompt(prompt, options) {
    this.updates.clearErrors();
    const response = this.cx.request(AGENT_METHODS.session_prompt, {
      sessionId: this.sessionId,
      prompt: this.promptBlocks(prompt)
    }, options);
    void response.then((value) => {
      this.updates.enqueue({
        kind: "stop",
        response: value,
        stopReason: value.stopReason
      });
    }, (error2) => {
      this.updates.reject(error2);
    });
    return response;
  }
  /**
   * Reads the next update or stop message for this session.
   */
  nextUpdate() {
    return this.updates.next();
  }
  /**
   * Reads text chunks until the current prompt turn stops.
   *
   * Only `agent_message_chunk` updates with text content are appended. Other
   * update types are ignored by this helper; use `nextUpdate()` when you need
   * tool calls, plans, or the final `PromptResponse`.
   */
  async readText() {
    let output2 = "";
    for (; ; ) {
      const message = await this.nextUpdate();
      if (message.kind === "stop") {
        return output2;
      }
      const { update } = message;
      if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
        output2 += update.content.text;
      }
    }
  }
  /**
   * Stops routing updates to this active-session helper.
   *
   * This does not close the ACP session on the agent. Use `ClientContext`
   * session lifecycle methods when the protocol session itself should be closed
   * or deleted.
   */
  dispose() {
    for (const registration of this.registrations.splice(0)) {
      registration.dispose();
    }
    this.updates.fail(new Error("Active session disposed"));
  }
  /**
   * Supports explicit resource management with `using`.
   */
  [Symbol.dispose]() {
    this.dispose();
  }
  promptBlocks(prompt) {
    if (typeof prompt === "string") {
      return [{ type: "text", text: prompt }];
    }
    if (Array.isArray(prompt)) {
      return prompt;
    }
    return [prompt];
  }
};
function requestSpec(method, params, mapResponse) {
  return {
    method,
    // Match Rust's empty-payload handling without bypassing required fields.
    params: (value) => parseParams(params, value ?? {}),
    mapResponse
  };
}
function notificationSpec(method, params) {
  return { method, params };
}
function specsByMethod(specs) {
  const byMethod = {};
  for (const spec of Object.values(specs)) {
    byMethod[spec.method] = spec;
  }
  return byMethod;
}
var agentRequestSpecs = {
  initialize: requestSpec(AGENT_METHODS.initialize, zInitializeRequest),
  newSession: requestSpec(AGENT_METHODS.session_new, zNewSessionRequest),
  loadSession: requestSpec(AGENT_METHODS.session_load, zLoadSessionRequest, emptyObjectResponse),
  unstable_forkSession: requestSpec(AGENT_METHODS.session_fork, zForkSessionRequest),
  unstable_rewindSession: requestSpec(AGENT_METHODS.session_rewind, zRewindSessionRequest, emptyObjectResponse),
  listSessions: requestSpec(AGENT_METHODS.session_list, zListSessionsRequest),
  deleteSession: requestSpec(AGENT_METHODS.session_delete, zDeleteSessionRequest, emptyObjectResponse),
  unstable_archiveSession: requestSpec(AGENT_METHODS.session_archive, zArchiveSessionRequest, emptyObjectResponse),
  unstable_unarchiveSession: requestSpec(AGENT_METHODS.session_unarchive, zUnarchiveSessionRequest, emptyObjectResponse),
  unstable_sessionStatus: requestSpec(AGENT_METHODS.session_status, zSessionStatusRequest),
  unstable_sessionOptions: requestSpec(AGENT_METHODS.session_options, zSessionOptionsRequest),
  setSessionTitle: requestSpec(AGENT_METHODS.session_set_title, zSetSessionTitleRequest),
  resumeSession: requestSpec(AGENT_METHODS.session_resume, zResumeSessionRequest),
  closeSession: requestSpec(AGENT_METHODS.session_close, zCloseSessionRequest, emptyObjectResponse),
  setSessionMode: requestSpec(AGENT_METHODS.session_set_mode, zSetSessionModeRequest, emptyObjectResponse),
  setSessionConfigOption: requestSpec(AGENT_METHODS.session_set_config_option, zSetSessionConfigOptionRequest),
  authenticate: requestSpec(AGENT_METHODS.authenticate, zAuthenticateRequest, emptyObjectResponse),
  unstable_listProviders: requestSpec(AGENT_METHODS.providers_list, zListProvidersRequest),
  unstable_setProvider: requestSpec(AGENT_METHODS.providers_set, zSetProviderRequest, emptyObjectResponse),
  unstable_disableProvider: requestSpec(AGENT_METHODS.providers_disable, zDisableProviderRequest, emptyObjectResponse),
  logout: requestSpec(AGENT_METHODS.logout, zLogoutRequest, emptyObjectResponse),
  authStatus: requestSpec(AGENT_METHODS.auth_status, zAuthStatusRequest, (response) => zAuthStatusResponse.parse(response)),
  unstable_quotaStatus: requestSpec(AGENT_METHODS.quota_status, zQuotaStatusRequest, (response) => zQuotaStatusResponse.parse(response)),
  prompt: requestSpec(AGENT_METHODS.session_prompt, zPromptRequest)
};
var agentNotificationSpecs = {
  cancel: notificationSpec(AGENT_METHODS.session_cancel, zCancelNotification),
  unstable_messageMcp: notificationSpec(AGENT_METHODS.mcp_message, zMessageMcpNotification)
};
var clientRequestSpecs = {
  requestPermission: requestSpec(CLIENT_METHODS.session_request_permission, zRequestPermissionRequest),
  writeTextFile: requestSpec(CLIENT_METHODS.fs_write_text_file, zWriteTextFileRequest, emptyObjectResponse),
  readTextFile: requestSpec(CLIENT_METHODS.fs_read_text_file, zReadTextFileRequest),
  createTerminal: requestSpec(CLIENT_METHODS.terminal_create, zCreateTerminalRequest),
  terminalOutput: requestSpec(CLIENT_METHODS.terminal_output, zTerminalOutputRequest),
  releaseTerminal: requestSpec(CLIENT_METHODS.terminal_release, zReleaseTerminalRequest, emptyObjectResponse),
  waitForTerminalExit: requestSpec(CLIENT_METHODS.terminal_wait_for_exit, zWaitForTerminalExitRequest),
  killTerminal: requestSpec(CLIENT_METHODS.terminal_kill, zKillTerminalRequest, emptyObjectResponse),
  createElicitation: requestSpec(CLIENT_METHODS.elicitation_create, zCreateElicitationRequest),
  unstable_messageMcp: requestSpec(CLIENT_METHODS.mcp_message, zMessageMcpRequest)
};
var sessionUpdateParser = sharedParamsParser(zSessionNotification);
var clientNotificationSpecs = {
  sessionUpdate: notificationSpec(CLIENT_METHODS.session_update, sessionUpdateParser),
  completeElicitation: notificationSpec(CLIENT_METHODS.elicitation_complete, zCompleteElicitationNotification),
  authStatusUpdate: notificationSpec(CLIENT_METHODS.auth_status_update, zAuthStatusUpdateNotification),
  unstable_quotaStatusUpdate: notificationSpec(CLIENT_METHODS.quota_status_update, zQuotaStatusUpdateNotification)
};
var agentRequestSpecsByMethod = specsByMethod(agentRequestSpecs);
var agentNotificationSpecsByMethod = specsByMethod(agentNotificationSpecs);
var clientRequestSpecsByMethod = specsByMethod(clientRequestSpecs);
var clientNotificationSpecsByMethod = specsByMethod(clientNotificationSpecs);
function agentRequestContext(params, client, signal, requestId, method) {
  return {
    method,
    params,
    requestId,
    signal,
    client
  };
}
function agentNotificationContext(params, client, signal, method) {
  return {
    method,
    params,
    signal,
    client
  };
}
function clientRequestContext(params, agent3, signal, requestId, method) {
  return {
    method,
    params,
    requestId,
    signal,
    agent: agent3
  };
}
function clientNotificationContext(params, agent3, signal, method) {
  return {
    method,
    params,
    signal,
    agent: agent3
  };
}
var SessionUpdateRouter = class {
  activeSessions = /* @__PURE__ */ new Map();
  handleMessage(message) {
    if (message.kind !== "notification" || message.method !== CLIENT_METHODS.session_update) {
      return Handled.no(message);
    }
    const notification = sessionUpdateParser.parseAndShare(message.params);
    const update = {
      kind: "session_update",
      notification,
      update: notification.update
    };
    const activeSessions = this.activeSessions.get(notification.sessionId);
    if (activeSessions && activeSessions.size > 0) {
      for (const session of activeSessions) {
        session.enqueue(update);
      }
    }
    return Handled.no(message);
  }
  attach(response, updates) {
    const sessions = this.activeSessions.get(response.sessionId) ?? /* @__PURE__ */ new Set();
    sessions.add(updates);
    this.activeSessions.set(response.sessionId, sessions);
    return new HandlerRegistration(() => {
      sessions.delete(updates);
      if (sessions.size === 0) {
        this.activeSessions.delete(response.sessionId);
      }
    });
  }
};
var sessionUpdateRouters = /* @__PURE__ */ new WeakMap();
function sessionUpdateRouter(cx) {
  let router = sessionUpdateRouters.get(cx);
  if (!router) {
    router = new SessionUpdateRouter();
    sessionUpdateRouters.set(cx, router);
  }
  return router;
}
function runConnectHandlers(connection, handlers2) {
  for (const handler of handlers2) {
    let result;
    try {
      result = handler(connection);
    } catch (error2) {
      connection.close(error2);
      throw error2;
    }
    void Promise.resolve(result).catch((error2) => {
      connection.close(error2);
    });
  }
}
var appBuilder = Symbol("appBuilder");
var runAgentConnectHandlers = Symbol("runAgentConnectHandlers");
var runClientConnectHandlers = Symbol("runClientConnectHandlers");
function agent(options) {
  return new AgentApp(options);
}
var AgentApp = class {
  builder = Connection.builder();
  connectHandlers = [];
  fallbackKinds = /* @__PURE__ */ new Set();
  hasInitializeHandler = false;
  constructor(options = {}) {
    this.builder.withHandler(agentInitializationGate(() => this.hasInitializeHandler));
    if (options.name) {
      this.builder.name(options.name);
    }
  }
  /** @internal */
  [appBuilder]() {
    return this.builder;
  }
  /** @internal */
  [runAgentConnectHandlers](connection) {
    runConnectHandlers(connection, this.connectHandlers);
  }
  connect(target, options = {}) {
    return this.connectConnection(target, options).connection;
  }
  /**
   * Connects this agent app to a stream or client app for the lifetime of `op`.
   *
   * The callback receives an `AgentContext` for calling client-side methods.
   * When `op` resolves or rejects, the connection is closed.
   */
  connectWith(target, op) {
    const { rawConnection, connection } = this.connectConnection(target);
    return rawConnection.runUntil(() => op(connection.client));
  }
  /**
   * Registers a handler that runs when this agent app opens a connection.
   *
   * Use this for connection-scoped work that needs to call client-side ACP
   * methods outside an inbound request handler, or to set up per-connection
   * state that the request handlers use.
   *
   * Handlers are called synchronously in registration order and are not
   * awaited. A handler that throws or rejects closes the connection. When they
   * are called depends on who opens the connection:
   *
   * - `connect(...)` and `connectWith(...)` call them before the connection
   *   handles its first inbound message, and so does the experimental
   *   `AgentProtocolRouter`'s `connect(...)` when it routes to this app. Only
   *   the work a handler does before its first `await` is guaranteed to come
   *   first.
   * - The experimental `AcpServer` calls them after the client has completed
   *   `initialize`, so messages they send cannot replace the initialize
   *   response. Request handlers, including `initialize`, can run before them.
   */
  onConnect(handler) {
    this.connectHandlers.push(handler);
    return this;
  }
  onRequest(method, handlerOrParams, handler) {
    if (method === "*") {
      if (handler)
        throw new Error("Wildcard handlers receive raw params; omit the parser.");
      if (this.fallbackKinds.has("request"))
        throw new Error("A request fallback is already registered.");
      this.fallbackKinds.add("request");
      return this.request({ method }, handlerOrParams);
    }
    if (handler) {
      return this.request({ method, params: handlerOrParams }, handler);
    }
    const spec = agentRequestSpecsByMethod[method];
    if (!spec) {
      throw new Error(`Unknown ACP request method '${method}'. Pass a params parser for custom methods.`);
    }
    if (method === AGENT_METHODS.initialize) {
      this.hasInitializeHandler = true;
    }
    return this.request(spec, handlerOrParams);
  }
  onNotification(method, handlerOrParams, handler) {
    if (method === "*") {
      if (handler)
        throw new Error("Wildcard handlers receive raw params; omit the parser.");
      if (this.fallbackKinds.has("notification"))
        throw new Error("A notification fallback is already registered.");
      this.fallbackKinds.add("notification");
      return this.notification({ method }, handlerOrParams);
    }
    if (handler) {
      return this.notification({ method, params: handlerOrParams }, handler);
    }
    const spec = agentNotificationSpecsByMethod[method];
    if (!spec) {
      throw new Error(`Unknown ACP notification method '${method}'. Pass a params parser for custom methods.`);
    }
    return this.notification(spec, handlerOrParams);
  }
  request(spec, handler) {
    registerAppRequest(this.builder, spec, (params, cx, signal, requestId, method) => agentRequestContext(params, AgentContext.create(cx, requestId), signal, requestId, method), handler, spec.mapResponse);
    return this;
  }
  notification(spec, handler) {
    registerAppNotification(this.builder, spec, (params, cx, signal, method) => agentNotificationContext(params, AgentContext.create(cx), signal, method), handler);
    return this;
  }
  connectConnection(target, options = {}) {
    if (isStream(target)) {
      const state2 = this.openStreamConnection(target);
      if (!options.deferConnectHandlers) {
        this[runAgentConnectHandlers](state2.connection);
      }
      return state2;
    }
    const [thisStream, peerStream] = memoryStreamPair();
    const peerRawConnection = target[appBuilder]().connect(peerStream);
    const peerConnection = clientConnection(peerRawConnection);
    const state = this.openStreamConnection(thisStream);
    void state.rawConnection.closed.then(() => peerRawConnection.closeFromPeer());
    void peerRawConnection.closed.then(() => state.rawConnection.closeFromPeer());
    try {
      target[runClientConnectHandlers](peerConnection);
      this[runAgentConnectHandlers](state.connection);
    } catch (error2) {
      peerConnection.close(error2);
      state.connection.close(error2);
      throw error2;
    }
    return state;
  }
  openStreamConnection(stream2) {
    const rawConnection = this.builder.connect(stream2);
    return {
      rawConnection,
      connection: agentConnection(rawConnection, this.connectHandlers)
    };
  }
};
var ClientApp = class {
  builder = Connection.builder();
  connectHandlers = [];
  fallbackKinds = /* @__PURE__ */ new Set();
  constructor(options = {}) {
    if (options.name) {
      this.builder.name(options.name);
    }
    this.builder.withHandler({
      handleMessage: (message, cx) => sessionUpdateRouter(cx).handleMessage(message),
      describe: () => "client-session-update-router"
    });
  }
  /** @internal */
  [appBuilder]() {
    return this.builder;
  }
  /** @internal */
  [runClientConnectHandlers](connection) {
    runConnectHandlers(connection, this.connectHandlers);
  }
  connect(target) {
    return this.connectConnection(target).connection;
  }
  /**
   * Connects this client app to a stream or agent app for the lifetime of `op`.
   *
   * The callback receives a `ClientContext` for calling agent-side methods.
   * When `op` resolves or rejects, the connection is closed.
   */
  connectWith(target, op) {
    const { rawConnection, connection } = this.connectConnection(target);
    return rawConnection.runUntil(() => op(connection.agent));
  }
  /**
   * Registers a handler that runs when this client app opens a connection.
   *
   * Use this for connection-scoped work that needs to call agent-side ACP
   * methods outside an inbound request handler.
   */
  onConnect(handler) {
    this.connectHandlers.push(handler);
    return this;
  }
  onRequest(method, handlerOrParams, handler) {
    if (method === "*") {
      if (handler)
        throw new Error("Wildcard handlers receive raw params; omit the parser.");
      if (this.fallbackKinds.has("request"))
        throw new Error("A request fallback is already registered.");
      this.fallbackKinds.add("request");
      return this.request({ method }, handlerOrParams);
    }
    if (handler) {
      return this.request({ method, params: handlerOrParams }, handler);
    }
    const spec = clientRequestSpecsByMethod[method];
    if (!spec) {
      throw new Error(`Unknown ACP request method '${method}'. Pass a params parser for custom methods.`);
    }
    return this.request(spec, handlerOrParams);
  }
  onNotification(method, handlerOrParams, handler) {
    if (method === "*") {
      if (handler)
        throw new Error("Wildcard handlers receive raw params; omit the parser.");
      if (this.fallbackKinds.has("notification"))
        throw new Error("A notification fallback is already registered.");
      this.fallbackKinds.add("notification");
      return this.notification({ method }, handlerOrParams);
    }
    if (handler) {
      return this.notification({ method, params: handlerOrParams }, handler);
    }
    const spec = clientNotificationSpecsByMethod[method];
    if (!spec) {
      throw new Error(`Unknown ACP notification method '${method}'. Pass a params parser for custom methods.`);
    }
    return this.notification(spec, handlerOrParams);
  }
  request(spec, handler) {
    registerAppRequest(this.builder, spec, (params, cx, signal, requestId, method) => clientRequestContext(params, ClientContext.create(cx, requestId), signal, requestId, method), handler, spec.mapResponse);
    return this;
  }
  notification(spec, handler) {
    registerAppNotification(this.builder, spec, (params, cx, signal, method) => clientNotificationContext(params, ClientContext.create(cx), signal, method), handler);
    return this;
  }
  connectConnection(target) {
    if (isStream(target)) {
      const state2 = this.openStreamConnection(target);
      this[runClientConnectHandlers](state2.connection);
      return state2;
    }
    const [thisStream, peerStream] = memoryStreamPair();
    const peerRawConnection = target[appBuilder]().connect(peerStream);
    const peerConnection = agentConnection(peerRawConnection);
    const state = this.openStreamConnection(thisStream);
    void state.rawConnection.closed.then(() => peerRawConnection.closeFromPeer());
    void peerRawConnection.closed.then(() => state.rawConnection.closeFromPeer());
    try {
      target[runAgentConnectHandlers](peerConnection);
      this[runClientConnectHandlers](state.connection);
    } catch (error2) {
      peerConnection.close(error2);
      state.connection.close(error2);
      throw error2;
    }
    return state;
  }
  openStreamConnection(stream2) {
    const rawConnection = this.builder.connect(stream2);
    return {
      rawConnection,
      connection: clientConnection(rawConnection, this.connectHandlers)
    };
  }
};
var TerminalHandle = class _TerminalHandle {
  /**
   * Terminal identifier returned by `terminal/create`.
   */
  id;
  sessionId;
  connection;
  constructor(id, sessionId, conn) {
    this.id = id;
    this.sessionId = sessionId;
    this.connection = conn;
  }
  /** @internal */
  static create(id, sessionId, conn) {
    return new _TerminalHandle(id, sessionId, conn);
  }
  /**
   * Gets the current terminal output without waiting for the command to exit.
   */
  currentOutput() {
    return this.connection.sendRequest(CLIENT_METHODS.terminal_output, {
      sessionId: this.sessionId,
      terminalId: this.id
    });
  }
  /**
   * Waits for the terminal command to complete and returns its exit status.
   */
  waitForExit() {
    return this.connection.sendRequest(CLIENT_METHODS.terminal_wait_for_exit, {
      sessionId: this.sessionId,
      terminalId: this.id
    });
  }
  /**
   * Kills the terminal command without releasing the terminal.
   *
   * The terminal remains valid after killing, allowing you to:
   * - Get the final output with `currentOutput()`
   * - Check the exit status
   * - Release the terminal when done
   *
   * Useful for implementing timeouts or cancellation.
   */
  kill() {
    return this.connection.sendRequest(CLIENT_METHODS.terminal_kill, {
      sessionId: this.sessionId,
      terminalId: this.id
    }, emptyObjectResponse);
  }
  /**
   * Releases the terminal and frees all associated resources.
   *
   * If the command is still running, it will be killed.
   * After release, the terminal ID becomes invalid and cannot be used
   * with other terminal methods.
   *
   * Tool calls that already reference this terminal will continue to
   * display its output.
   *
   * **Important:** Always call this method when done with the terminal.
   */
  release() {
    return this.connection.sendRequest(CLIENT_METHODS.terminal_release, {
      sessionId: this.sessionId,
      terminalId: this.id
    }, emptyObjectResponse);
  }
  /**
   * Releases the terminal when used with `await using`.
   */
  async [Symbol.asyncDispose]() {
    await this.release();
  }
};

// node_modules/@agentclientprotocol/sdk/dist/v1/methods.js
var methods = {
  agent: {
    initialize: AGENT_METHODS.initialize,
    authenticate: AGENT_METHODS.authenticate,
    logout: AGENT_METHODS.logout,
    auth: {
      status: AGENT_METHODS.auth_status
    },
    quota: {
      status: AGENT_METHODS.quota_status
    },
    providers: {
      list: AGENT_METHODS.providers_list,
      set: AGENT_METHODS.providers_set,
      disable: AGENT_METHODS.providers_disable
    },
    session: {
      new: AGENT_METHODS.session_new,
      load: AGENT_METHODS.session_load,
      list: AGENT_METHODS.session_list,
      delete: AGENT_METHODS.session_delete,
      fork: AGENT_METHODS.session_fork,
      rewind: AGENT_METHODS.session_rewind,
      archive: AGENT_METHODS.session_archive,
      unarchive: AGENT_METHODS.session_unarchive,
      status: AGENT_METHODS.session_status,
      options: AGENT_METHODS.session_options,
      setTitle: AGENT_METHODS.session_set_title,
      resume: AGENT_METHODS.session_resume,
      close: AGENT_METHODS.session_close,
      setMode: AGENT_METHODS.session_set_mode,
      setConfigOption: AGENT_METHODS.session_set_config_option,
      prompt: AGENT_METHODS.session_prompt,
      cancel: AGENT_METHODS.session_cancel
    },
    mcp: {
      message: AGENT_METHODS.mcp_message
    }
  },
  client: {
    session: {
      requestPermission: CLIENT_METHODS.session_request_permission,
      update: CLIENT_METHODS.session_update
    },
    fs: {
      writeTextFile: CLIENT_METHODS.fs_write_text_file,
      readTextFile: CLIENT_METHODS.fs_read_text_file
    },
    terminal: {
      create: CLIENT_METHODS.terminal_create,
      output: CLIENT_METHODS.terminal_output,
      release: CLIENT_METHODS.terminal_release,
      waitForExit: CLIENT_METHODS.terminal_wait_for_exit,
      kill: CLIENT_METHODS.terminal_kill
    },
    mcp: {
      message: CLIENT_METHODS.mcp_message
    },
    elicitation: {
      create: CLIENT_METHODS.elicitation_create,
      complete: CLIENT_METHODS.elicitation_complete
    },
    auth: {
      statusUpdate: CLIENT_METHODS.auth_status_update
    },
    quota: {
      statusUpdate: CLIENT_METHODS.quota_status_update
    }
  },
  protocol: {
    cancelRequest: PROTOCOL_METHODS.cancel_request
  }
};

// node_modules/@agentclientprotocol/sdk/dist/v1/acp.js
function ndJsonStream2(output2, input2, options) {
  return ndJsonStream(output2, input2, options);
}

// node_modules/@agentclientprotocol/sdk/dist/mcp/core.js
var MCP_MESSAGE_METHOD = "mcp/message";
var MCP_PROTOCOL_VERSION = "2026-07-28";
var MCP_META_PROTOCOL_VERSION = "io.modelcontextprotocol/protocolVersion";
var MCP_META_CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
var MCP_META_CLIENT_INFO = "io.modelcontextprotocol/clientInfo";
var McpBindingErrorCode = {
  /**
   * Malformed envelope, a duplicate active `(serverId, requestId)`, or a
   * `sessionId` the provider rejects or needs and did not get.
   */
  invalidParams: -32602,
  /** The ACP operation was cancelled. */
  requestCancelled: -32800,
  /**
   * The receiver has reached a capacity limit, such as its number of active
   * requests. A later attempt can succeed.
   */
  overloaded: -32004,
  /** No registration is available for the requested server ID. */
  resourceNotFound: -32002,
  /** The backend or transport failed without a valid MCP outcome. */
  internalError: -32603
};
function isMcpServerAcp(server2) {
  return isJsonObject(server2) && server2.type === "acp" && typeof server2.name === "string" && typeof server2.serverId === "string";
}
function generateId(prefix) {
  return `${prefix}:${globalThis.crypto.randomUUID()}`;
}
function routeKey(serverId, requestId) {
  return JSON.stringify([serverId, requestId]);
}
function isJsonObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function optionalObject(value) {
  if (value === void 0 || value === null)
    return void 0;
  return isJsonObject(value) ? value : false;
}
function envelopeOf(params) {
  return {
    serverId: params.serverId,
    requestId: params.requestId,
    method: params.method,
    params: params.params ?? void 0,
    sessionId: params.sessionId ?? void 0,
    toolCallId: params.toolCallId ?? void 0,
    meta: params._meta ?? void 0
  };
}
function isMcpErrorObject(value) {
  return isJsonObject(value) && Number.isInteger(value.code) && typeof value.message === "string";
}
function parseMcpOutcome(value) {
  if (!isJsonObject(value))
    return void 0;
  const meta = optionalObject(value._meta);
  const carrierMeta = meta === false || meta === void 0 ? {} : { _meta: meta };
  if (Object.hasOwn(value, "result")) {
    return { result: value.result, ...carrierMeta };
  }
  if (isMcpErrorObject(value.error)) {
    return { error: value.error, ...carrierMeta };
  }
  return void 0;
}
function withMcpRequestMeta(params, options = {}) {
  const base = params ?? {};
  const existing = optionalObject(base._meta);
  const meta = { ...existing || {} };
  if (!Object.hasOwn(meta, MCP_META_PROTOCOL_VERSION)) {
    meta[MCP_META_PROTOCOL_VERSION] = MCP_PROTOCOL_VERSION;
  }
  if (!Object.hasOwn(meta, MCP_META_CLIENT_CAPABILITIES)) {
    meta[MCP_META_CLIENT_CAPABILITIES] = options.clientCapabilities ?? {};
  }
  if (options.clientInfo && !Object.hasOwn(meta, MCP_META_CLIENT_INFO)) {
    meta[MCP_META_CLIENT_INFO] = options.clientInfo;
  }
  return { ...base, _meta: meta };
}
var ConnectionState = class {
  create;
  states = /* @__PURE__ */ new WeakMap();
  constructor(create) {
    this.create = create;
  }
  get(cx) {
    let state = this.states.get(cx);
    if (!state) {
      state = this.create();
      this.states.set(cx, state);
    }
    return state;
  }
  peek(cx) {
    return this.states.get(cx);
  }
};
var McpOverAcpCaller = class {
  options;
  connections = new ConnectionState(() => /* @__PURE__ */ new Map());
  constructor(options = {}) {
    this.options = options;
  }
  /**
   * Sends one MCP request to a declared server over the connection behind
   * `context`, and returns its inner outcome.
   *
   * Required MCP 2026-07-28 metadata is added to `params._meta` unless already
   * present. Outer ACP failures, including cancellation and binding errors,
   * reject with a `RequestError`; inner MCP errors resolve as `{ error }`.
   *
   * `options.sessionId` and `options.toolCallId` name the ACP session and tool
   * call the request is sent for. A `toolCallId` without a `sessionId` rejects
   * before anything is sent.
   */
  async request(context, serverId, method, params, options = {}) {
    const cx = connectionOf(context);
    const routes = this.connections.get(cx);
    const { sessionId, toolCallId } = options;
    if (toolCallId != null && sessionId == null) {
      throw new Error(`MCP request for tool call ${toolCallId} has no sessionId. Pass the sessionId of the session that reports this tool call, or leave toolCallId out`);
    }
    const requestId = options.requestId ?? generateId("mcp-request");
    const key = routeKey(serverId, requestId);
    if (routes.has(key)) {
      throw new Error(`MCP request ${requestId} is already active for server ${serverId}`);
    }
    routes.set(key, options.onNotification ?? (() => {
    }));
    try {
      const response = await cx.sendRequest(MCP_MESSAGE_METHOD, {
        serverId,
        requestId,
        method,
        params: withMcpRequestMeta(params, this.options),
        ...sessionId != null ? { sessionId } : {},
        ...toolCallId != null ? { toolCallId } : {},
        ...options._meta ? { _meta: options._meta } : {}
      }, void 0, options.signal ? { cancellationSignal: options.signal } : void 0);
      const outcome = parseMcpOutcome(response);
      if (!outcome) {
        throw new RequestError(McpBindingErrorCode.internalError, "Invalid MCP-over-ACP response carrier", { response });
      }
      return outcome;
    } finally {
      routes.delete(key);
    }
  }
  /**
   * Handles an incoming `mcp/message` notification. Register it with
   * `onNotification(methods.agent.mcp.message, caller.handleNotification)`.
   *
   * Notifications for unknown or already completed requests are dropped.
   */
  handleNotification = (context) => {
    const envelope = envelopeOf(context.params);
    const listener = this.connections.peek(connectionOf(context.client))?.get(routeKey(envelope.serverId, envelope.requestId));
    if (!listener)
      return;
    try {
      listener({
        method: envelope.method,
        ...envelope.params === void 0 ? {} : { params: envelope.params },
        ...envelope.meta === void 0 ? {} : { _meta: envelope.meta }
      });
    } catch (error2) {
      console.error("MCP-over-ACP notification listener failed", error2);
    }
  };
};

// node_modules/@agentclientprotocol/sdk/dist/v2/unstable/schema/index.js
var AGENT_METHODS2 = {
  initialize: "initialize",
  auth_login: "auth/login",
  providers_list: "providers/list",
  providers_set: "providers/set",
  providers_disable: "providers/disable",
  session_new: "session/new",
  session_set_config_option: "session/set_config_option",
  session_prompt: "session/prompt",
  session_cancel: "session/cancel",
  mcp_message: "mcp/message",
  session_list: "session/list",
  session_delete: "session/delete",
  session_fork: "session/fork",
  session_rewind: "session/rewind",
  session_archive: "session/archive",
  session_unarchive: "session/unarchive",
  session_status: "session/status",
  session_options: "session/options",
  session_set_title: "session/set_title",
  session_resume: "session/resume",
  session_close: "session/close",
  tool_call_cancel: "tool_call/cancel",
  terminal_cancel: "terminal/cancel",
  auth_logout: "auth/logout",
  auth_status: "auth/status",
  quota_status: "quota/status"
};
var CLIENT_METHODS2 = {
  session_request_permission: "session/request_permission",
  session_update: "session/update",
  mcp_message: "mcp/message",
  elicitation_create: "elicitation/create",
  elicitation_complete: "elicitation/complete",
  auth_status_update: "auth/status_update",
  quota_status_update: "quota/status_update"
};
var PROTOCOL_METHODS2 = {
  cancel_request: "$/cancel_request"
};
var PROTOCOL_VERSION2 = 2;

// node_modules/@agentclientprotocol/sdk/dist/v2/unstable/schema/zod.gen.js
var zRequestId2 = union([wideInt(), string2()]);
var zSessionId2 = string2();
var zToolCallId2 = string2();
var zToolKind2 = union([
  literal("read"),
  literal("edit"),
  literal("delete"),
  literal("move"),
  literal("search"),
  literal("execute"),
  literal("think"),
  literal("fetch"),
  literal("switch_mode"),
  literal("other"),
  string2()
]);
var zToolCallStatus2 = union([
  literal("pending"),
  literal("in_progress"),
  literal("paused"),
  literal("completed"),
  literal("failed"),
  literal("cancelled"),
  string2()
]);
var zRole2 = union([
  literal("assistant"),
  literal("user"),
  string2()
]);
var zAnnotations2 = object({
  audience: defaultOnError(vecSkipError(zRole2).nullish(), () => void 0),
  lastModified: defaultOnError(string2().nullish(), () => void 0),
  priority: defaultOnError(number2().gte(0).lte(1).nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zTextContent2 = object({
  text: string2(),
  annotations: defaultOnError(zAnnotations2.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zMediaType = string2();
var zImageContent2 = object({
  data: string2(),
  mimeType: zMediaType,
  uri: defaultOnError(url().nullish(), () => void 0),
  annotations: defaultOnError(zAnnotations2.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAudioContent2 = object({
  data: string2(),
  mimeType: zMediaType,
  annotations: defaultOnError(zAnnotations2.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zIconTheme = union([
  literal("light"),
  literal("dark"),
  string2()
]);
var zIcon = object({
  src: url(),
  mimeType: defaultOnError(zMediaType.nullish(), () => void 0),
  sizes: defaultOnError(vecSkipError(string2()).nullish(), () => void 0),
  theme: defaultOnError(zIconTheme.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zResourceLink2 = object({
  name: string2(),
  uri: url(),
  title: defaultOnError(string2().nullish(), () => void 0),
  description: defaultOnError(string2().nullish(), () => void 0),
  icons: defaultOnError(vecSkipError(zIcon).nullish(), () => void 0),
  mimeType: defaultOnError(zMediaType.nullish(), () => void 0),
  size: defaultOnError(wideInt().gte(0).nullish(), () => void 0),
  annotations: defaultOnError(zAnnotations2.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zTextResourceContents2 = object({
  text: string2(),
  uri: url(),
  mimeType: defaultOnError(zMediaType.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zBlobResourceContents2 = object({
  blob: string2(),
  uri: url(),
  mimeType: defaultOnError(zMediaType.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zEmbeddedResourceResource2 = union([
  zTextResourceContents2,
  zBlobResourceContents2
]);
var zEmbeddedResource2 = object({
  resource: zEmbeddedResourceResource2,
  annotations: defaultOnError(zAnnotations2.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSkillReference = object({
  name: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zContentBlock2 = preserveCustomPayload(union([
  zTextContent2.and(object({
    type: literal("text")
  })),
  zImageContent2.and(object({
    type: literal("image")
  })),
  zAudioContent2.and(object({
    type: literal("audio")
  })),
  zResourceLink2.and(object({
    type: literal("resource_link")
  })),
  zEmbeddedResource2.and(object({
    type: literal("resource")
  })),
  zSkillReference.and(object({
    type: literal("skill")
  })),
  excludeKnownTags(object({
    type: string2()
  }), "type", ["audio", "image", "resource", "resource_link", "skill", "text"])
]), "type", ["audio", "image", "resource", "resource_link", "skill", "text"]);
var zContent2 = object({
  content: zContentBlock2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zDiffFileType = union([
  literal("text"),
  literal("binary"),
  literal("directory"),
  literal("symlink"),
  string2()
]);
var zAbsolutePath = string2();
var zDiffPathChange = object({
  path: zAbsolutePath
});
var zDiffPathPairChange = object({
  oldPath: zAbsolutePath,
  path: zAbsolutePath
});
var zDiffChange = preserveCustomPayload(intersection(union([
  zDiffPathChange.and(object({
    operation: literal("add")
  })),
  zDiffPathChange.and(object({
    operation: literal("delete")
  })),
  zDiffPathChange.and(object({
    operation: literal("modify")
  })),
  zDiffPathPairChange.and(object({
    operation: literal("move")
  })),
  zDiffPathPairChange.and(object({
    operation: literal("copy")
  })),
  excludeKnownTags(object({
    operation: string2()
  }), "operation", ["add", "copy", "delete", "modify", "move"])
]), object({
  fileType: defaultOnError(zDiffFileType.nullish(), () => void 0),
  mimeType: defaultOnError(zMediaType.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
})), "operation", ["add", "copy", "delete", "modify", "move"]);
var zDiffPatchFormat = union([literal("git_patch"), string2()]);
var zDiffPatch = object({
  format: zDiffPatchFormat,
  text: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zDiff2 = object({
  changes: vecSkipError(zDiffChange),
  patch: defaultOnError(zDiffPatch.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zTerminalId2 = string2();
var zTerminal2 = object({
  terminalId: zTerminalId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionReference2 = object({
  sessionId: zSessionId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zToolCallContent2 = preserveCustomPayload(union([
  zContent2.and(object({
    type: literal("content")
  })),
  zDiff2.and(object({
    type: literal("diff")
  })),
  zTerminal2.and(object({
    type: literal("terminal")
  })),
  zSessionReference2.and(object({
    type: literal("session")
  })),
  excludeKnownTags(object({
    type: string2()
  }), "type", ["content", "diff", "session", "terminal"])
]), "type", ["content", "diff", "session", "terminal"]);
var zToolCallLocation2 = object({
  path: zAbsolutePath,
  line: defaultOnError(int().gte(1).max(4294967295, {
    error: "Invalid value: Expected uint32 to be <= 4294967295"
  }).nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zToolCallCancelCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zToolCallCapabilities = object({
  cancel: defaultOnError(zToolCallCancelCapabilities.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zToolCallUpdate2 = object({
  toolCallId: zToolCallId2,
  name: defaultOnError(string2().nullish(), () => void 0),
  title: defaultOnError(string2().nullish(), () => void 0),
  kind: defaultOnError(zToolKind2.nullish(), () => void 0),
  status: defaultOnError(zToolCallStatus2.nullish(), () => void 0),
  content: defaultOnError(vecSkipError(zToolCallContent2).nullish(), () => void 0),
  locations: defaultOnError(vecSkipError(zToolCallLocation2).nullish(), () => void 0),
  rawInput: defaultOnError(unknown().optional(), () => void 0),
  rawOutput: defaultOnError(unknown().optional(), () => void 0),
  capabilities: defaultOnError(zToolCallCapabilities.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zToolCallPermissionSubject = object({
  toolCall: zToolCallUpdate2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCommandPermissionSubject = object({
  command: string2(),
  cwd: zAbsolutePath,
  toolCallId: defaultOnError(zToolCallId2.nullish(), () => void 0),
  terminalId: defaultOnError(zTerminalId2.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zRequestPermissionSubject = preserveCustomPayload(union([
  zToolCallPermissionSubject.and(object({
    type: literal("tool_call")
  })),
  zCommandPermissionSubject.and(object({
    type: literal("command")
  })),
  excludeKnownTags(object({
    type: string2()
  }), "type", ["command", "tool_call"])
]), "type", ["command", "tool_call"]);
var zPermissionOptionId2 = string2();
var zPermissionOptionKind2 = union([
  literal("allow_once"),
  literal("allow_always"),
  literal("reject_once"),
  literal("reject_always"),
  string2()
]);
var zPermissionOption2 = object({
  optionId: zPermissionOptionId2,
  name: string2(),
  kind: zPermissionOptionKind2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zRequestPermissionRequest2 = object({
  sessionId: zSessionId2,
  title: string2(),
  description: defaultOnError(string2().nullish(), () => void 0),
  subject: zRequestPermissionSubject.nullish(),
  options: array(zPermissionOption2).min(1),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zElicitationSessionScope2 = forbidKeys(object({
  sessionId: zSessionId2,
  toolCallId: defaultOnError(zToolCallId2.nullish(), () => void 0)
}), ["requestId"]);
var zElicitationRequestScope2 = forbidKeys(object({
  requestId: zRequestId2
}), ["sessionId", "toolCallId"]);
var zElicitationSchemaType2 = literal("object");
var zStringFormat2 = union([
  literal("email"),
  literal("uri"),
  literal("date"),
  literal("date-time"),
  string2()
]);
var zEnumOption2 = object({
  const: string2(),
  title: string2(),
  description: defaultOnError(string2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zStringPropertySchema2 = object({
  title: defaultOnError(string2().nullish(), () => void 0),
  description: defaultOnError(string2().nullish(), () => void 0),
  minLength: int().gte(0).max(4294967295, {
    error: "Invalid value: Expected uint32 to be <= 4294967295"
  }).nullish(),
  maxLength: int().gte(0).max(4294967295, {
    error: "Invalid value: Expected uint32 to be <= 4294967295"
  }).nullish(),
  format: zStringFormat2.nullish(),
  default: defaultOnError(string2().nullish(), () => void 0),
  enum: array(string2()).min(1).nullish(),
  oneOf: array(zEnumOption2).min(1).nullish(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zNumberPropertySchema2 = object({
  title: defaultOnError(string2().nullish(), () => void 0),
  description: defaultOnError(string2().nullish(), () => void 0),
  minimum: number2().nullish(),
  maximum: number2().nullish(),
  default: defaultOnError(number2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zIntegerPropertySchema2 = object({
  title: defaultOnError(string2().nullish(), () => void 0),
  description: defaultOnError(string2().nullish(), () => void 0),
  minimum: wideInt().nullish(),
  maximum: wideInt().nullish(),
  default: defaultOnError(wideInt().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zBooleanPropertySchema2 = object({
  title: defaultOnError(string2().nullish(), () => void 0),
  description: defaultOnError(string2().nullish(), () => void 0),
  default: defaultOnError(boolean2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zStringMultiSelectItems2 = object({
  enum: array(string2()).min(1),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zTitledMultiSelectItems2 = forbidKeys(object({
  anyOf: array(zEnumOption2).min(1),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
}), ["type"]);
var zMultiSelectItems2 = preserveCustomPayload(union([
  zStringMultiSelectItems2.and(object({
    type: literal("string")
  })),
  excludeKnownTags(object({
    type: string2()
  }), "type", ["string"]),
  zTitledMultiSelectItems2
]), "type", ["string"]);
var zMultiSelectPropertySchema2 = object({
  title: defaultOnError(string2().nullish(), () => void 0),
  description: defaultOnError(string2().nullish(), () => void 0),
  minItems: wideInt().gte(0).nullish(),
  maxItems: wideInt().gte(0).nullish(),
  items: zMultiSelectItems2,
  default: defaultOnError(vecSkipError(string2()).nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zElicitationPropertySchema2 = preserveCustomPayload(union([
  zStringPropertySchema2.and(object({
    type: literal("string")
  })),
  zNumberPropertySchema2.and(object({
    type: literal("number")
  })),
  zIntegerPropertySchema2.and(object({
    type: literal("integer")
  })),
  zBooleanPropertySchema2.and(object({
    type: literal("boolean")
  })),
  zMultiSelectPropertySchema2.and(object({
    type: literal("array")
  })),
  excludeKnownTags(object({
    type: string2()
  }), "type", ["array", "boolean", "integer", "number", "string"])
]), "type", ["array", "boolean", "integer", "number", "string"]);
var zElicitationSchema2 = object({
  type: zElicitationSchemaType2,
  title: defaultOnError(string2().nullish(), () => void 0),
  properties: record(string2(), zElicitationPropertySchema2),
  required: array(string2()).nullish(),
  description: defaultOnError(string2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zElicitationFormMode2 = intersection(exactlyOneByRequiredKeys([zElicitationSessionScope2, zElicitationRequestScope2], [["sessionId"], ["requestId"]]), object({
  requestedSchema: zElicitationSchema2
}));
var zElicitationId2 = string2();
var zElicitationUrlMode2 = intersection(exactlyOneByRequiredKeys([zElicitationSessionScope2, zElicitationRequestScope2], [["sessionId"], ["requestId"]]), object({
  elicitationId: zElicitationId2,
  url: url()
}));
var zCreateElicitationRequest2 = preserveCustomPayload(intersection(union([
  zElicitationFormMode2.and(object({
    mode: literal("form")
  })),
  zElicitationUrlMode2.and(object({
    mode: literal("url")
  })),
  excludeKnownTags(intersection(exactlyOneByRequiredKeys([zElicitationSessionScope2, zElicitationRequestScope2], [["sessionId"], ["requestId"]]), object({
    mode: string2()
  })), "mode", ["form", "url"])
]), object({
  message: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
})), "mode", ["form", "url"]);
var zMcpServerAcpId2 = string2();
var zMcpRequestId2 = string2();
var zMessageMcpRequest2 = requireCompanionKey(object({
  serverId: zMcpServerAcpId2,
  requestId: zMcpRequestId2,
  method: string2(),
  params: record(string2(), unknown()).nullish(),
  sessionId: zSessionId2.nullish(),
  toolCallId: defaultOnError(zToolCallId2.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
}), "toolCallId", "sessionId");
var zExtRequest2 = unknown();
var zAgentRequest2 = object({
  id: zRequestId2,
  method: string2(),
  params: union([
    zRequestPermissionRequest2,
    zCreateElicitationRequest2,
    zMessageMcpRequest2,
    zExtRequest2
  ]).nullish()
});
var zProtocolVersion2 = int().gte(0).lte(65535);
var zImplementation2 = object({
  name: string2(),
  title: defaultOnError(string2().nullish(), () => void 0),
  version: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPromptImageCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPromptAudioCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPromptEmbeddedContextCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPromptSkillInlineCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPromptSkillCapabilities = object({
  inline: defaultOnError(zPromptSkillInlineCapabilities.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPromptCapabilities2 = object({
  image: defaultOnError(zPromptImageCapabilities.nullish(), () => void 0),
  audio: defaultOnError(zPromptAudioCapabilities.nullish(), () => void 0),
  embeddedContext: defaultOnError(zPromptEmbeddedContextCapabilities.nullish(), () => void 0),
  skill: defaultOnError(zPromptSkillCapabilities.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zMcpStdioCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zMcpHttpCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zMcpAcpCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zMcpCapabilities2 = object({
  stdio: defaultOnError(zMcpStdioCapabilities.nullish(), () => void 0),
  http: defaultOnError(zMcpHttpCapabilities.nullish(), () => void 0),
  acp: defaultOnError(zMcpAcpCapabilities.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionDeleteCapabilities2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionAdditionalDirectoriesCapabilities2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionSystemPromptOverrideCapabilities2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionSystemPromptModeCapabilities2 = object({
  override: defaultOnError(zSessionSystemPromptOverrideCapabilities2.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionSystemPromptCapabilities2 = object({
  mode: defaultOnError(zSessionSystemPromptModeCapabilities2.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionForkCapabilities2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionArchiveCapabilities2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionStatusCapabilities2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionOptionsCapabilities2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionTitleCapabilities2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionCapabilities2 = object({
  prompt: defaultOnError(zPromptCapabilities2.nullish(), () => void 0),
  mcp: defaultOnError(zMcpCapabilities2.nullish(), () => void 0),
  delete: defaultOnError(zSessionDeleteCapabilities2.nullish(), () => void 0),
  additionalDirectories: defaultOnError(zSessionAdditionalDirectoriesCapabilities2.nullish(), () => void 0),
  systemPrompt: defaultOnError(zSessionSystemPromptCapabilities2.nullish(), () => void 0),
  fork: defaultOnError(zSessionForkCapabilities2.nullish(), () => void 0),
  archive: defaultOnError(zSessionArchiveCapabilities2.nullish(), () => void 0),
  status: defaultOnError(zSessionStatusCapabilities2.nullish(), () => void 0),
  options: defaultOnError(zSessionOptionsCapabilities2.nullish(), () => void 0),
  title: defaultOnError(zSessionTitleCapabilities2.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAuthStatusCapabilities2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAgentAuthCapabilities2 = object({
  status: defaultOnError(zAuthStatusCapabilities2.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zProvidersCapabilities2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zQuotaCapabilities2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAgentCapabilities2 = object({
  session: defaultOnError(zSessionCapabilities2.nullish(), () => void 0),
  auth: defaultOnError(zAgentAuthCapabilities2.nullish(), () => void 0),
  providers: defaultOnError(zProvidersCapabilities2.nullish(), () => void 0),
  quota: defaultOnError(zQuotaCapabilities2.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAuthMethodId2 = string2();
var zEnvVariable2 = object({
  name: string2(),
  value: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAuthMethodTerminal2 = object({
  methodId: zAuthMethodId2,
  name: string2(),
  description: defaultOnError(string2().nullish(), () => void 0),
  args: defaultOnNull(array(string2()), () => []).optional(),
  env: defaultOnNull(array(zEnvVariable2), () => []).optional(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAuthMethodAgent2 = object({
  methodId: zAuthMethodId2,
  name: string2(),
  description: defaultOnError(string2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAuthMethod2 = preserveCustomPayload(union([
  zAuthMethodTerminal2.and(object({
    type: literal("terminal")
  })),
  zAuthMethodAgent2.and(object({
    type: literal("agent")
  })),
  excludeKnownTags(object({
    type: string2(),
    methodId: zAuthMethodId2,
    name: string2()
  }), "type", ["agent", "terminal"])
]), "type", ["agent", "terminal"]);
var zInitializeResponse2 = object({
  protocolVersion: zProtocolVersion2,
  info: zImplementation2,
  capabilities: defaultOnError(zAgentCapabilities2.optional().default({}), () => ({})),
  authMethods: defaultOnError(vecSkipError(zAuthMethod2).optional(), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zLoginAuthResponse = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zProviderId2 = string2();
var zLlmProtocol2 = union([
  literal("anthropic"),
  literal("openai"),
  literal("azure"),
  literal("vertex"),
  literal("bedrock"),
  string2()
]);
var zProviderCurrentConfig2 = object({
  apiType: zLlmProtocol2,
  baseUrl: url(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zProviderInfo2 = object({
  providerId: zProviderId2,
  supported: requiredDefaultOnError(vecSkipError(zLlmProtocol2), () => []),
  required: boolean2(),
  current: zProviderCurrentConfig2.nullish(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zListProvidersResponse2 = object({
  providers: array(zProviderInfo2),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSetProviderResponse2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zDisableProviderResponse2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zLogoutAuthResponse = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAuthState2 = union([
  literal("authenticated"),
  literal("unauthenticated"),
  literal("not_required"),
  literal("unknown"),
  string2()
]);
var zAuthAccount2 = object({
  label: string2(),
  description: defaultOnError(string2().nullish(), () => void 0),
  active: defaultOnError(boolean2().nullish(), () => void 0),
  name: defaultOnError(string2().nullish(), () => void 0),
  email: defaultOnError(string2().nullish(), () => void 0),
  organization: defaultOnError(string2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAuthStatusResponse2 = object({
  state: zAuthState2,
  accounts: defaultOnError(vecSkipError(zAuthAccount2).optional(), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zQuotaPoolId2 = string2();
var zQuotaPoolState2 = union([
  literal("available"),
  literal("exhausted"),
  literal("unavailable"),
  string2()
]);
var zQuotaMeterId2 = string2();
var zQuotaMeterStatus2 = union([
  literal("ok"),
  literal("warning"),
  literal("exceeded"),
  string2()
]);
var zQuotaMeter2 = object({
  meterId: zQuotaMeterId2,
  label: defaultOnError(string2().nullish(), () => void 0),
  usedPercent: defaultOnError(number2().nullish(), () => void 0),
  used: defaultOnError(number2().nullish(), () => void 0),
  limit: defaultOnError(number2().nullish(), () => void 0),
  remaining: defaultOnError(number2().nullish(), () => void 0),
  unit: defaultOnError(string2().nullish(), () => void 0),
  window: defaultOnError(string2().nullish(), () => void 0),
  resetsAt: defaultOnError(iso_exports.datetime({ offset: true }).nullish(), () => void 0),
  status: defaultOnError(zQuotaMeterStatus2.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zQuotaPool2 = object({
  poolId: zQuotaPoolId2,
  label: defaultOnError(string2().nullish(), () => void 0),
  description: defaultOnError(string2().nullish(), () => void 0),
  url: defaultOnError(url().nullish(), () => void 0),
  state: defaultOnError(zQuotaPoolState2.nullish(), () => void 0),
  meters: requiredDefaultOnError(vecSkipError(zQuotaMeter2), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zQuotaStatusResponse2 = object({
  pools: requiredDefaultOnError(vecSkipError(zQuotaPool2), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionConfigId2 = string2();
var zSessionConfigOptionCategory2 = union([
  literal("mode"),
  literal("model"),
  literal("model_config"),
  literal("speed"),
  literal("thought_level"),
  string2()
]);
var zSessionConfigValueId2 = string2();
var zSessionConfigSelectOption2 = object({
  value: zSessionConfigValueId2,
  name: string2(),
  description: defaultOnError(string2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionConfigGroupId2 = string2();
var zSessionConfigSelectGroup2 = object({
  groupId: zSessionConfigGroupId2,
  name: string2(),
  options: requiredDefaultOnError(vecSkipError(zSessionConfigSelectOption2), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionConfigSelectOptions2 = union([
  array(zSessionConfigSelectOption2).min(1),
  array(zSessionConfigSelectGroup2).min(1)
]);
var zSessionConfigSelect2 = object({
  currentValue: zSessionConfigValueId2,
  options: zSessionConfigSelectOptions2
});
var zSessionConfigBoolean2 = object({
  currentValue: boolean2()
});
var zSessionConfigOption2 = preserveCustomPayload(intersection(union([
  zSessionConfigSelect2.and(object({
    type: literal("select")
  })),
  zSessionConfigBoolean2.and(object({
    type: literal("boolean")
  })),
  excludeKnownTags(object({
    type: string2()
  }), "type", ["boolean", "select"])
]), object({
  configId: zSessionConfigId2,
  name: string2(),
  description: defaultOnError(string2().nullish(), () => void 0),
  category: defaultOnError(zSessionConfigOptionCategory2.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
})), "type", ["boolean", "select"]);
var zTextCommandInput = object({
  hint: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAvailableCommandInput2 = preserveCustomPayload(union([
  zTextCommandInput.and(object({
    type: literal("text")
  })),
  excludeKnownTags(object({
    type: string2()
  }), "type", ["text"])
]), "type", ["text"]);
var zCommand = object({
  name: string2(),
  description: string2(),
  input: defaultOnError(zAvailableCommandInput2.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSkill = object({
  name: string2(),
  description: string2(),
  path: defaultOnError(zAbsolutePath.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAvailableCommand2 = preserveCustomPayload(union([
  zCommand.and(object({
    type: literal("command")
  })),
  zSkill.and(object({
    type: literal("skill")
  })),
  excludeKnownTags(object({
    type: string2(),
    name: string2(),
    description: string2()
  }), "type", ["command", "skill"])
]), "type", ["command", "skill"]);
var zNewSessionResponse2 = object({
  sessionId: zSessionId2,
  configOptions: defaultOnError(vecSkipError(zSessionConfigOption2).optional(), () => []),
  availableCommands: defaultOnError(vecSkipError(zAvailableCommand2).optional(), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionInfo2 = object({
  sessionId: zSessionId2,
  cwd: zAbsolutePath,
  additionalDirectories: defaultOnNull(array(zAbsolutePath), () => []).optional(),
  title: defaultOnError(string2().nullish(), () => void 0),
  updatedAt: defaultOnError(iso_exports.datetime({ offset: true }).nullish(), () => void 0),
  archived: defaultOnError(boolean2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionListCursor = string2();
var zListSessionsResponse2 = object({
  sessions: requiredDefaultOnError(vecSkipError(zSessionInfo2), () => []),
  nextCursor: zSessionListCursor.nullish(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zDeleteSessionResponse2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zForkSessionResponse2 = object({
  sessionId: zSessionId2,
  configOptions: defaultOnError(vecSkipError(zSessionConfigOption2).optional(), () => []),
  availableCommands: defaultOnError(vecSkipError(zAvailableCommand2).optional(), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zRewindSessionResponse2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zArchiveSessionResponse2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zUnarchiveSessionResponse2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionStatus2 = union([
  literal("open"),
  literal("saved"),
  string2()
]);
var zBackgroundTerminal = object({
  terminalId: zTerminalId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zBackgroundToolCall = object({
  toolCallId: zToolCallId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zBackgroundSubagent = object({
  sessionId: zSessionId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zBackgroundWork = preserveCustomPayload(union([
  zBackgroundTerminal.and(object({
    type: literal("terminal")
  })),
  zBackgroundToolCall.and(object({
    type: literal("tool_call")
  })),
  zBackgroundSubagent.and(object({
    type: literal("subagent")
  })),
  excludeKnownTags(object({
    type: string2()
  }), "type", ["subagent", "terminal", "tool_call"])
]), "type", ["subagent", "terminal", "tool_call"]);
var zRunningStateUpdate2 = object({
  background: defaultOnError(array(zBackgroundWork).nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zErrorCode2 = union([
  literal(-32700),
  literal(-32600),
  literal(-32601),
  literal(-32602),
  literal(-32603),
  literal(-32800),
  literal(-32e3),
  literal(-32002),
  literal(-32022),
  literal(-32003),
  literal(-32004),
  int().min(-2147483648, {
    error: "Invalid value: Expected int32 to be >= -2147483648"
  }).max(2147483647, {
    error: "Invalid value: Expected int32 to be <= 2147483647"
  })
]);
var zUnsupportedProtocolVersionErrorData = object({
  requested: zProtocolVersion2,
  supported: array(zProtocolVersion2),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionNotFoundErrorData = object({
  sessionId: zSessionId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zQuotaExceededErrorData = object({
  poolId: defaultOnError(zQuotaPoolId2.nullish(), () => void 0),
  meterId: defaultOnError(zQuotaMeterId2.nullish(), () => void 0),
  resetsAt: defaultOnError(iso_exports.datetime({ offset: true }).nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zErrorData = unknown();
var zError2 = object({
  code: zErrorCode2,
  message: string2(),
  data: defaultOnError(zErrorData.nullish(), () => void 0)
});
var zErrorStopReason2 = object({
  error: defaultOnError(zError2.nullish(), () => void 0)
});
var zUsage2 = object({
  totalTokens: wideInt().gte(0),
  inputTokens: wideInt().gte(0),
  outputTokens: wideInt().gte(0),
  thoughtTokens: defaultOnError(wideInt().gte(0).nullish(), () => void 0),
  cachedReadTokens: defaultOnError(wideInt().gte(0).nullish(), () => void 0),
  cachedWriteTokens: defaultOnError(wideInt().gte(0).nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zIdleStateUpdate2 = defaultOnErrorOptionalStringTag(preserveCustomPayload(intersection(union([
  object({
    stopReason: literal("end_turn")
  }),
  object({
    stopReason: literal("max_tokens")
  }),
  object({
    stopReason: literal("max_turn_requests")
  }),
  object({
    stopReason: literal("refusal")
  }),
  object({
    stopReason: literal("cancelled")
  }),
  zErrorStopReason2.and(object({
    stopReason: literal("error")
  })),
  excludeKnownTags(object({
    stopReason: string2()
  }), "stopReason", [
    "cancelled",
    "end_turn",
    "error",
    "max_tokens",
    "max_turn_requests",
    "refusal"
  ]),
  object({
    stopReason: _null3().optional()
  })
]), object({
  usage: defaultOnError(zUsage2.nullish(), () => void 0),
  background: defaultOnError(array(zBackgroundWork).nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0),
  stopReason: defaultOnError(string2().nullish(), () => void 0)
})), "stopReason", [
  "cancelled",
  "end_turn",
  "error",
  "max_tokens",
  "max_turn_requests",
  "refusal"
]), "stopReason");
var zRequiresActionStateUpdate2 = object({
  background: defaultOnError(array(zBackgroundWork).nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zUnknownStateUpdate2 = object({
  background: defaultOnError(array(zBackgroundWork).nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zStateUpdate2 = preserveCustomPayload(union([
  zRunningStateUpdate2.and(object({
    state: literal("running")
  })),
  zIdleStateUpdate2.and(object({
    state: literal("idle")
  })),
  zRequiresActionStateUpdate2.and(object({
    state: literal("requires_action")
  })),
  zUnknownStateUpdate2.and(object({
    state: literal("unknown")
  })),
  excludeKnownTags(object({
    state: string2()
  }), "state", ["idle", "requires_action", "running", "unknown"])
]), "state", ["idle", "requires_action", "running", "unknown"]);
var zSessionStatusResponse2 = object({
  status: zSessionStatus2,
  state: defaultOnError(zStateUpdate2.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionOptionsResponse2 = object({
  configOptions: defaultOnError(vecSkipError(zSessionConfigOption2).optional(), () => []),
  availableCommands: defaultOnError(vecSkipError(zAvailableCommand2).optional(), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSetSessionTitleResponse2 = object({
  title: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zResumeSessionResponse2 = object({
  configOptions: defaultOnError(vecSkipError(zSessionConfigOption2).optional(), () => []),
  availableCommands: defaultOnError(vecSkipError(zAvailableCommand2).optional(), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCloseSessionResponse2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCancelToolCallResponse = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCancelTerminalResponse = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSetSessionConfigOptionResponse2 = object({
  configOptions: vecSkipError(zSessionConfigOption2),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zMessageId2 = string2();
var zPromptResponse2 = object({
  messageId: zMessageId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zExtResponse2 = unknown();
var zAgentResponse2 = union([
  object({
    id: zRequestId2,
    result: union([
      zInitializeResponse2,
      zLoginAuthResponse,
      zListProvidersResponse2,
      zSetProviderResponse2,
      zDisableProviderResponse2,
      zLogoutAuthResponse,
      zAuthStatusResponse2,
      zQuotaStatusResponse2,
      zNewSessionResponse2,
      zListSessionsResponse2,
      zDeleteSessionResponse2,
      zForkSessionResponse2,
      zRewindSessionResponse2,
      zArchiveSessionResponse2,
      zUnarchiveSessionResponse2,
      zSessionStatusResponse2,
      zSessionOptionsResponse2,
      zSetSessionTitleResponse2,
      zResumeSessionResponse2,
      zCloseSessionResponse2,
      zCancelToolCallResponse,
      zCancelTerminalResponse,
      zSetSessionConfigOptionResponse2,
      zPromptResponse2,
      zExtResponse2
    ])
  }),
  object({
    id: union([wideInt(), string2()]).nullable(),
    error: zError2
  })
]);
var zContentChunk2 = object({
  messageId: zMessageId2,
  content: zContentBlock2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zUserMessage = object({
  messageId: zMessageId2,
  content: defaultOnError(vecSkipError(zContentBlock2).nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAgentMessage = object({
  messageId: zMessageId2,
  content: defaultOnError(vecSkipError(zContentBlock2).nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAgentThought = object({
  messageId: zMessageId2,
  content: defaultOnError(vecSkipError(zContentBlock2).nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zToolCallContentChunk = object({
  toolCallId: zToolCallId2,
  content: zToolCallContent2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zTerminalOutput = object({
  data: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zTerminalExitStatus2 = object({
  exitCode: defaultOnError(wideInt().nullish(), () => void 0),
  signal: defaultOnError(string2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zTerminalSize = object({
  cols: int().gte(1).lte(65535),
  rows: int().gte(1).lte(65535),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zTerminalCancelCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zTerminalCapabilities = object({
  cancel: defaultOnError(zTerminalCancelCapabilities.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zTerminalUpdate = object({
  terminalId: zTerminalId2,
  command: defaultOnError(string2().nullish(), () => void 0),
  cwd: defaultOnError(zAbsolutePath.nullish(), () => void 0),
  output: defaultOnError(zTerminalOutput.nullish(), () => void 0),
  exitStatus: defaultOnError(zTerminalExitStatus2.nullish(), () => void 0),
  size: defaultOnError(zTerminalSize.nullish(), () => void 0),
  capabilities: defaultOnError(zTerminalCapabilities.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zTerminalOutputChunk = object({
  terminalId: zTerminalId2,
  data: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPlanId2 = string2();
var zPlanEntryPriority2 = union([
  literal("high"),
  literal("medium"),
  literal("low"),
  string2()
]);
var zPlanEntryStatus2 = union([
  literal("pending"),
  literal("in_progress"),
  literal("completed"),
  literal("cancelled"),
  string2()
]);
var zPlanEntry2 = object({
  content: string2(),
  priority: zPlanEntryPriority2,
  status: zPlanEntryStatus2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPlanItems2 = object({
  planId: zPlanId2,
  entries: vecSkipError(zPlanEntry2),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPlanMarkdown2 = object({
  planId: zPlanId2,
  content: string2(),
  path: defaultOnError(zAbsolutePath.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPlanUpdateContent2 = preserveCustomPayload(union([
  zPlanItems2.and(object({
    type: literal("items")
  })),
  zPlanMarkdown2.and(object({
    type: literal("markdown")
  })),
  excludeKnownTags(object({
    type: string2(),
    planId: zPlanId2
  }), "type", ["items", "markdown"])
]), "type", ["items", "markdown"]);
var zPlanUpdate2 = object({
  plan: zPlanUpdateContent2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPlanRemoved2 = object({
  planId: zPlanId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAvailableCommandsUpdate2 = object({
  availableCommands: vecSkipError(zAvailableCommand2),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zConfigOptionUpdate2 = object({
  configOptions: vecSkipError(zSessionConfigOption2),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionInfoUpdate2 = object({
  title: defaultOnError(string2().nullish(), () => void 0),
  updatedAt: defaultOnError(iso_exports.datetime({ offset: true }).nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCost2 = object({
  amount: number2(),
  currency: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zUsageUpdate2 = object({
  used: wideInt().gte(0).nullish(),
  size: wideInt().gte(0).nullish(),
  cost: defaultOnError(zCost2.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zNoticeSeverity2 = union([
  literal("info"),
  literal("warning"),
  literal("error"),
  string2()
]);
var zNotice2 = object({
  severity: zNoticeSeverity2,
  title: string2().min(1),
  description: defaultOnError(string2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCompactionId2 = string2();
var zCompactionStatus2 = union([
  literal("in_progress"),
  literal("completed"),
  literal("failed"),
  literal("cancelled"),
  string2()
]);
var zCompactionUpdate2 = object({
  compactionId: zCompactionId2,
  status: defaultOnError(zCompactionStatus2.nullish(), () => void 0),
  summary: defaultOnError(vecSkipError(zContentBlock2).nullish(), () => void 0),
  error: defaultOnError(string2().nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCompactionSummaryChunk2 = object({
  compactionId: zCompactionId2,
  content: zContentBlock2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zReplayComplete = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPromptSuggestion2 = object({
  prompt: array(zContentBlock2).min(1),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPromptSuggestionsUpdate2 = object({
  suggestions: vecSkipError(zPromptSuggestion2),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCursorId2 = string2();
var zCursorForkCapabilities2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCursorRewindCapabilities2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCursorCapabilities2 = object({
  fork: defaultOnError(zCursorForkCapabilities2.nullish(), () => void 0),
  rewind: defaultOnError(zCursorRewindCapabilities2.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCursorAnchorPosition2 = union([
  literal("before"),
  literal("after"),
  string2()
]);
var zCursorMessageAnchor2 = object({
  messageId: zMessageId2,
  position: zCursorAnchorPosition2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCursorToolCallAnchor2 = object({
  toolCallId: zToolCallId2,
  position: zCursorAnchorPosition2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCursorCompactionAnchor2 = object({
  compactionId: zCompactionId2,
  position: zCursorAnchorPosition2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCursorAnchor2 = preserveCustomPayload(union([
  zCursorMessageAnchor2.and(object({
    type: literal("user_message")
  })),
  zCursorMessageAnchor2.and(object({
    type: literal("agent_message")
  })),
  zCursorMessageAnchor2.and(object({
    type: literal("agent_thought")
  })),
  zCursorMessageAnchor2.and(object({
    type: literal("session_message")
  })),
  zCursorToolCallAnchor2.and(object({
    type: literal("tool_call")
  })),
  zCursorCompactionAnchor2.and(object({
    type: literal("compaction")
  })),
  excludeKnownTags(object({
    type: string2()
  }), "type", [
    "agent_message",
    "agent_thought",
    "compaction",
    "session_message",
    "tool_call",
    "user_message"
  ])
]), "type", [
  "agent_message",
  "agent_thought",
  "compaction",
  "session_message",
  "tool_call",
  "user_message"
]);
var zCursorUpdate2 = object({
  cursorId: zCursorId2,
  capabilities: defaultOnError(zCursorCapabilities2.nullish(), () => void 0),
  anchor: zCursorAnchor2.nullish(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionRewound2 = object({
  cursorId: zCursorId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionCancelCapabilities2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSubagentSessionCapabilities2 = object({
  cancel: defaultOnError(zSessionCancelCapabilities2.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSubagentUpdate2 = object({
  sessionId: zSessionId2,
  title: defaultOnError(string2().nullish(), () => void 0),
  description: defaultOnError(string2().nullish(), () => void 0),
  capabilities: defaultOnError(zSubagentSessionCapabilities2.nullish(), () => void 0),
  state: defaultOnError(zStateUpdate2.nullish(), () => void 0),
  cwd: zAbsolutePath.nullish(),
  additionalDirectories: array(zAbsolutePath).nullish(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionMessage2 = object({
  messageId: zMessageId2,
  senderSessionId: defaultOnError(zSessionId2.nullish(), () => void 0),
  recipientSessionId: defaultOnError(zSessionId2.nullish(), () => void 0),
  senderMessageId: defaultOnError(zMessageId2.nullish(), () => void 0),
  recipientMessageId: defaultOnError(zMessageId2.nullish(), () => void 0),
  content: defaultOnError(vecSkipError(zContentBlock2).nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionMessageChunk2 = object({
  messageId: zMessageId2,
  content: zContentBlock2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionUpdate2 = preserveCustomPayload(union([
  zContentChunk2.and(object({
    sessionUpdate: literal("user_message_chunk")
  })),
  zUserMessage.and(object({
    sessionUpdate: literal("user_message")
  })),
  zContentChunk2.and(object({
    sessionUpdate: literal("agent_message_chunk")
  })),
  zAgentMessage.and(object({
    sessionUpdate: literal("agent_message")
  })),
  zContentChunk2.and(object({
    sessionUpdate: literal("agent_thought_chunk")
  })),
  zAgentThought.and(object({
    sessionUpdate: literal("agent_thought")
  })),
  zStateUpdate2.and(object({
    sessionUpdate: literal("state_update")
  })),
  zToolCallContentChunk.and(object({
    sessionUpdate: literal("tool_call_content_chunk")
  })),
  zToolCallUpdate2.and(object({
    sessionUpdate: literal("tool_call_update")
  })),
  zTerminalUpdate.and(object({
    sessionUpdate: literal("terminal_update")
  })),
  zTerminalOutputChunk.and(object({
    sessionUpdate: literal("terminal_output_chunk")
  })),
  zPlanUpdate2.and(object({
    sessionUpdate: literal("plan_update")
  })),
  zPlanRemoved2.and(object({
    sessionUpdate: literal("plan_removed")
  })),
  zAvailableCommandsUpdate2.and(object({
    sessionUpdate: literal("available_commands_update")
  })),
  zConfigOptionUpdate2.and(object({
    sessionUpdate: literal("config_option_update")
  })),
  zSessionInfoUpdate2.and(object({
    sessionUpdate: literal("session_info_update")
  })),
  zUsageUpdate2.and(object({
    sessionUpdate: literal("usage_update")
  })),
  zNotice2.and(object({
    sessionUpdate: literal("notice")
  })),
  zCompactionUpdate2.and(object({
    sessionUpdate: literal("compaction_update")
  })),
  zCompactionSummaryChunk2.and(object({
    sessionUpdate: literal("compaction_summary_chunk")
  })),
  zReplayComplete.and(object({
    sessionUpdate: literal("replay_complete")
  })),
  zPromptSuggestionsUpdate2.and(object({
    sessionUpdate: literal("prompt_suggestions_update")
  })),
  zCursorUpdate2.and(object({
    sessionUpdate: literal("cursor_update")
  })),
  zSessionRewound2.and(object({
    sessionUpdate: literal("session_rewound")
  })),
  zSubagentUpdate2.and(object({
    sessionUpdate: literal("subagent_update")
  })),
  zSessionMessage2.and(object({
    sessionUpdate: literal("session_message")
  })),
  zSessionMessageChunk2.and(object({
    sessionUpdate: literal("session_message_chunk")
  })),
  excludeKnownTags(object({
    sessionUpdate: string2()
  }), "sessionUpdate", [
    "agent_message",
    "agent_message_chunk",
    "agent_thought",
    "agent_thought_chunk",
    "available_commands_update",
    "compaction_summary_chunk",
    "compaction_update",
    "config_option_update",
    "cursor_update",
    "notice",
    "plan_removed",
    "plan_update",
    "prompt_suggestions_update",
    "replay_complete",
    "session_info_update",
    "session_message",
    "session_message_chunk",
    "session_rewound",
    "state_update",
    "subagent_update",
    "terminal_output_chunk",
    "terminal_update",
    "tool_call_content_chunk",
    "tool_call_update",
    "usage_update",
    "user_message",
    "user_message_chunk"
  ])
]), "sessionUpdate", [
  "agent_message",
  "agent_message_chunk",
  "agent_thought",
  "agent_thought_chunk",
  "available_commands_update",
  "compaction_summary_chunk",
  "compaction_update",
  "config_option_update",
  "cursor_update",
  "notice",
  "plan_removed",
  "plan_update",
  "prompt_suggestions_update",
  "replay_complete",
  "session_info_update",
  "session_message",
  "session_message_chunk",
  "session_rewound",
  "state_update",
  "subagent_update",
  "terminal_output_chunk",
  "terminal_update",
  "tool_call_content_chunk",
  "tool_call_update",
  "usage_update",
  "user_message",
  "user_message_chunk"
]);
var zUpdateSessionNotification = object({
  sessionId: zSessionId2,
  update: zSessionUpdate2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCompleteElicitationNotification2 = object({
  elicitationId: zElicitationId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAuthStatusUpdateNotification2 = object({
  state: zAuthState2,
  accounts: defaultOnError(vecSkipError(zAuthAccount2).optional(), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zQuotaStatusUpdateNotification2 = object({
  pools: requiredDefaultOnError(vecSkipError(zQuotaPool2), () => []),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zExtNotification2 = unknown();
var zAgentNotification2 = object({
  method: string2(),
  params: union([
    zUpdateSessionNotification,
    zCompleteElicitationNotification2,
    zAuthStatusUpdateNotification2,
    zQuotaStatusUpdateNotification2,
    zExtNotification2
  ]).nullish()
});
var zTerminalAuthCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zClientAuthCapabilities = object({
  terminal: defaultOnError(zTerminalAuthCapabilities.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zElicitationFormCapabilities2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zElicitationUrlCapabilities2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zElicitationCapabilities2 = object({
  form: defaultOnError(zElicitationFormCapabilities2.nullish(), () => void 0),
  url: defaultOnError(zElicitationUrlCapabilities2.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPromptSuggestionsImageCapabilities2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPromptSuggestionsAudioCapabilities2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPromptSuggestionsEmbeddedContextCapabilities2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zPromptSuggestionsCapabilities2 = object({
  image: defaultOnError(zPromptSuggestionsImageCapabilities2.nullish(), () => void 0),
  audio: defaultOnError(zPromptSuggestionsAudioCapabilities2.nullish(), () => void 0),
  embeddedContext: defaultOnError(zPromptSuggestionsEmbeddedContextCapabilities2.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCommandsSkillCapabilities = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCommandsCapabilities = object({
  skill: defaultOnError(zCommandsSkillCapabilities.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionRewindCapabilities2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zClientSessionCapabilities2 = object({
  promptSuggestions: defaultOnError(zPromptSuggestionsCapabilities2.nullish(), () => void 0),
  commands: defaultOnError(zCommandsCapabilities.nullish(), () => void 0),
  rewind: defaultOnError(zSessionRewindCapabilities2.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zClientCapabilities2 = object({
  auth: defaultOnError(zClientAuthCapabilities.nullish(), () => void 0),
  elicitation: defaultOnError(zElicitationCapabilities2.nullish(), () => void 0),
  session: defaultOnError(zClientSessionCapabilities2.nullish(), () => void 0),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zInitializeRequest2 = object({
  protocolVersion: zProtocolVersion2,
  info: zImplementation2,
  capabilities: defaultOnError(zClientCapabilities2.optional().default({}), () => ({})),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zLoginAuthRequest = object({
  methodId: zAuthMethodId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zListProvidersRequest2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSetProviderRequest2 = object({
  providerId: zProviderId2,
  apiType: zLlmProtocol2,
  baseUrl: url(),
  headers: record(string2(), string2()).optional(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zDisableProviderRequest2 = object({
  providerId: zProviderId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zLogoutAuthRequest = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zAuthStatusRequest2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zQuotaStatusRequest2 = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zHttpHeader2 = object({
  name: string2(),
  value: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zMcpServerHttp2 = object({
  name: string2(),
  url: url(),
  headers: defaultOnNull(array(zHttpHeader2), () => []).optional(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zMcpServerAcp2 = object({
  name: string2(),
  serverId: zMcpServerAcpId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zMcpServerStdio2 = object({
  name: string2(),
  command: zAbsolutePath,
  args: defaultOnNull(array(string2()), () => []).optional(),
  env: defaultOnNull(array(zEnvVariable2), () => []).optional(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zMcpServer2 = preserveCustomPayload(union([
  zMcpServerHttp2.and(object({
    type: literal("http")
  })),
  zMcpServerAcp2.and(object({
    type: literal("acp")
  })),
  zMcpServerStdio2.and(object({
    type: literal("stdio")
  })),
  excludeKnownTags(object({
    type: string2()
  }), "type", ["acp", "http", "stdio"])
]), "type", ["acp", "http", "stdio"]);
var zSystemPromptMode2 = union([
  literal("append"),
  literal("override"),
  string2()
]);
var zSystemPrompt2 = object({
  mode: zSystemPromptMode2,
  content: array(zContentBlock2).min(1),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zInitialSessionConfigOption2 = preserveCustomPayload(intersection(union([
  object({
    type: literal("id"),
    value: zSessionConfigValueId2
  }),
  object({
    type: literal("boolean"),
    value: boolean2()
  }),
  excludeKnownTags(object({
    type: string2(),
    value: unknown()
  }), "type", ["boolean", "id"])
]), object({
  configId: zSessionConfigId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
})), "type", ["boolean", "id"]);
var zNewSessionRequest2 = object({
  cwd: zAbsolutePath,
  additionalDirectories: defaultOnNull(array(zAbsolutePath), () => []).optional(),
  mcpServers: defaultOnNull(array(zMcpServer2), () => []).optional(),
  systemPrompt: zSystemPrompt2.nullish(),
  configOptions: defaultOnNull(array(zInitialSessionConfigOption2), () => []).optional(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionArchiveFilter2 = union([
  literal("exclude"),
  literal("include"),
  literal("only"),
  string2()
]);
var zListSessionsRequest2 = object({
  cwd: zAbsolutePath.nullish(),
  cursor: zSessionListCursor.nullish(),
  archived: zSessionArchiveFilter2.nullish(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zDeleteSessionRequest2 = object({
  sessionId: zSessionId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zForkSessionRequest2 = object({
  sessionId: zSessionId2,
  cursorId: zCursorId2.nullish(),
  cwd: zAbsolutePath,
  additionalDirectories: defaultOnNull(array(zAbsolutePath), () => []).optional(),
  mcpServers: defaultOnNull(array(zMcpServer2), () => []).optional(),
  systemPrompt: zSystemPrompt2.nullish(),
  configOptions: defaultOnNull(array(zInitialSessionConfigOption2), () => []).optional(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zRewindSessionRequest2 = object({
  sessionId: zSessionId2,
  cursorId: zCursorId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zArchiveSessionRequest2 = object({
  sessionId: zSessionId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zUnarchiveSessionRequest2 = object({
  sessionId: zSessionId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionStatusRequest2 = object({
  sessionId: zSessionId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSessionOptionsRequest2 = object({
  cwd: zAbsolutePath,
  additionalDirectories: defaultOnNull(array(zAbsolutePath), () => []).optional(),
  sessionId: zSessionId2.nullish(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSetSessionTitleRequest2 = object({
  sessionId: zSessionId2,
  title: string2(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zReplayFromStart = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zReplayFrom = preserveCustomPayload(union([
  zReplayFromStart.and(object({
    type: literal("start")
  })),
  excludeKnownTags(object({
    type: string2()
  }), "type", ["start"])
]), "type", ["start"]);
var zResumeSessionRequest2 = object({
  sessionId: zSessionId2,
  cwd: zAbsolutePath,
  additionalDirectories: defaultOnNull(array(zAbsolutePath), () => []).optional(),
  mcpServers: defaultOnNull(array(zMcpServer2), () => []).optional(),
  replayFrom: zReplayFrom.nullish(),
  systemPrompt: zSystemPrompt2.nullish(),
  configOptions: defaultOnNull(array(zInitialSessionConfigOption2), () => []).optional(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCloseSessionRequest2 = object({
  sessionId: zSessionId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCancelToolCallRequest = object({
  sessionId: zSessionId2,
  toolCallId: zToolCallId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zCancelTerminalRequest = object({
  sessionId: zSessionId2,
  terminalId: zTerminalId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSetSessionConfigOptionRequest2 = preserveCustomPayload(intersection(union([
  object({
    type: literal("id"),
    value: zSessionConfigValueId2
  }),
  object({
    type: literal("boolean"),
    value: boolean2()
  }),
  excludeKnownTags(object({
    type: string2(),
    value: unknown()
  }), "type", ["boolean", "id"])
]), object({
  sessionId: zSessionId2,
  configId: zSessionConfigId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
})), "type", ["boolean", "id"]);
var zIdempotencyKey = string2().min(1).max(255);
var zPromptRequest2 = object({
  sessionId: zSessionId2,
  prompt: array(zContentBlock2).min(1),
  idempotencyKey: zIdempotencyKey.nullish(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zClientRequest2 = object({
  id: zRequestId2,
  method: string2(),
  params: union([
    zInitializeRequest2,
    zLoginAuthRequest,
    zListProvidersRequest2,
    zSetProviderRequest2,
    zDisableProviderRequest2,
    zLogoutAuthRequest,
    zAuthStatusRequest2,
    zQuotaStatusRequest2,
    zNewSessionRequest2,
    zListSessionsRequest2,
    zDeleteSessionRequest2,
    zForkSessionRequest2,
    zRewindSessionRequest2,
    zArchiveSessionRequest2,
    zUnarchiveSessionRequest2,
    zSessionStatusRequest2,
    zSessionOptionsRequest2,
    zSetSessionTitleRequest2,
    zResumeSessionRequest2,
    zCloseSessionRequest2,
    zCancelToolCallRequest,
    zCancelTerminalRequest,
    zSetSessionConfigOptionRequest2,
    zPromptRequest2,
    zExtRequest2
  ]).nullish()
});
var zCancelledPermissionOutcome = object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zSelectedPermissionOutcome2 = object({
  optionId: zPermissionOptionId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zRequestPermissionOutcome2 = preserveCustomPayload(union([
  zCancelledPermissionOutcome.and(object({
    outcome: literal("cancelled")
  })),
  zSelectedPermissionOutcome2.and(object({
    outcome: literal("selected")
  })),
  excludeKnownTags(object({
    outcome: string2()
  }), "outcome", ["cancelled", "selected"])
]), "outcome", ["cancelled", "selected"]);
var zRequestPermissionResponse2 = object({
  outcome: zRequestPermissionOutcome2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zElicitationContentValue2 = unknown();
var zElicitationAcceptAction2 = object({
  content: record(string2(), zElicitationContentValue2).nullish()
});
var zCreateElicitationResponse2 = preserveCustomPayload(intersection(union([
  zElicitationAcceptAction2.and(object({
    action: literal("accept")
  })),
  object({
    action: literal("decline")
  }),
  object({
    action: literal("cancel")
  }),
  excludeKnownTags(object({
    action: string2()
  }), "action", ["accept", "cancel", "decline"])
]), object({
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
})), "action", ["accept", "cancel", "decline"]);
var zMcpError2 = looseObject({
  code: int().min(-2147483648, {
    error: "Invalid value: Expected int32 to be >= -2147483648"
  }).max(2147483647, {
    error: "Invalid value: Expected int32 to be <= 2147483647"
  }),
  message: string2(),
  data: unknown().optional()
});
var zMessageMcpResponse2 = union([
  object({
    result: unknown(),
    _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
  }),
  object({
    error: zMcpError2,
    _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
  })
]);
var zClientResponse2 = union([
  object({
    id: zRequestId2,
    result: union([
      zRequestPermissionResponse2,
      zCreateElicitationResponse2,
      zMessageMcpResponse2,
      zExtResponse2
    ])
  }),
  object({
    id: union([wideInt(), string2()]).nullable(),
    error: zError2
  })
]);
var zCancelSessionNotification = object({
  sessionId: zSessionId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zMessageMcpNotification2 = object({
  serverId: zMcpServerAcpId2,
  requestId: zMcpRequestId2,
  method: string2(),
  params: record(string2(), unknown()).nullish(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zClientNotification2 = object({
  method: string2(),
  params: union([
    zCancelSessionNotification,
    zMessageMcpNotification2,
    zExtNotification2
  ]).nullish()
});
var zCancelRequestNotification2 = object({
  requestId: zRequestId2,
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zInitializeProxyRequest2 = zInitializeRequest2;
var zProxySuccessorRequest2 = object({
  method: string2(),
  params: unknown().optional(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zProxyRequest2 = object({
  id: zRequestId2,
  method: string2(),
  params: union([zInitializeProxyRequest2, zProxySuccessorRequest2]).nullish()
});
var zInitializeProxyResponse2 = zInitializeResponse2;
var zProxySuccessorResponse2 = unknown();
var zProxyResponse2 = union([
  object({
    id: zRequestId2,
    result: union([zInitializeProxyResponse2, zProxySuccessorResponse2])
  }),
  object({
    id: union([wideInt(), string2()]).nullable(),
    error: zError2
  })
]);
var zProxySuccessorNotification2 = object({
  method: string2(),
  params: unknown().optional(),
  _meta: defaultOnError(record(string2(), unknown()).nullish(), () => void 0)
});
var zProxyNotification2 = object({
  method: string2(),
  params: zProxySuccessorNotification2.nullish()
});

// node_modules/@agentclientprotocol/sdk/dist/v2/unstable/schema/guards.gen.js
function tagOf(value, key) {
  return typeof value === "object" && value !== null ? value[key] : void 0;
}
var zGuardRequestPermissionSubjectToolCall = zToolCallPermissionSubject.and(object({ type: literal("tool_call") }));
var zGuardRequestPermissionSubjectCommand = zCommandPermissionSubject.and(object({
  toolCallId: zToolCallId2.nullish(),
  terminalId: zTerminalId2.nullish()
})).and(object({ type: literal("command") }));
var zGuardToolCallContentContent = zContent2.and(object({ type: literal("content") }));
var zGuardToolCallContentDiff = zDiff2.and(object({ patch: zDiffPatch.nullish() })).and(object({ type: literal("diff") }));
var zGuardToolCallContentTerminal = zTerminal2.and(object({ type: literal("terminal") }));
var zGuardToolCallContentSession = zSessionReference2.and(object({ type: literal("session") }));
var zGuardContentBlockText = zTextContent2.and(object({ annotations: zAnnotations2.nullish() })).and(object({ type: literal("text") }));
var zGuardContentBlockImage = zImageContent2.and(object({ annotations: zAnnotations2.nullish() })).and(object({ type: literal("image") }));
var zGuardContentBlockAudio = zAudioContent2.and(object({ annotations: zAnnotations2.nullish() })).and(object({ type: literal("audio") }));
var zGuardContentBlockResourceLink = zResourceLink2.and(object({
  mimeType: zMediaType.nullish(),
  annotations: zAnnotations2.nullish()
})).and(object({ type: literal("resource_link") }));
var zGuardContentBlockResource = zEmbeddedResource2.and(object({ annotations: zAnnotations2.nullish() })).and(object({ type: literal("resource") }));
var zGuardContentBlockSkill = zSkillReference.and(object({ type: literal("skill") }));
var zGuardDiffChangeAdd = zDiffPathChange.and(object({ operation: literal("add") }));
var zGuardDiffChangeDelete = zDiffPathChange.and(object({ operation: literal("delete") }));
var zGuardDiffChangeModify = zDiffPathChange.and(object({ operation: literal("modify") }));
var zGuardDiffChangeMove = zDiffPathPairChange.and(object({ operation: literal("move") }));
var zGuardDiffChangeCopy = zDiffPathPairChange.and(object({ operation: literal("copy") }));
var zGuardCreateElicitationRequestForm = zElicitationFormMode2.and(object({ mode: literal("form") })).and(object({ message: string2() }));
var zGuardCreateElicitationRequestUrl = zElicitationUrlMode2.and(object({ mode: literal("url") })).and(object({ message: string2() }));
var zGuardCreateElicitationRequestCustom = exactlyOneByRequiredKeys([zElicitationSessionScope2, zElicitationRequestScope2], [["sessionId"], ["requestId"]]).and(object({ message: string2() }));
var zGuardElicitationPropertySchemaString = zStringPropertySchema2.and(object({ type: literal("string") }));
var zGuardElicitationPropertySchemaNumber = zNumberPropertySchema2.and(object({ type: literal("number") }));
var zGuardElicitationPropertySchemaInteger = zIntegerPropertySchema2.and(object({ type: literal("integer") }));
var zGuardElicitationPropertySchemaBoolean = zBooleanPropertySchema2.and(object({ type: literal("boolean") }));
var zGuardElicitationPropertySchemaArray = zMultiSelectPropertySchema2.and(object({ type: literal("array") }));
var zGuardMultiSelectItemsString = zStringMultiSelectItems2.and(object({ type: literal("string") }));
var zGuardAuthMethodTerminal = zAuthMethodTerminal2.and(object({ type: literal("terminal") }));
var zGuardAuthMethodAgent = zAuthMethodAgent2.and(object({ type: literal("agent") }));
var zGuardAuthMethodCustom = object({
  methodId: zAuthMethodId2,
  name: string2()
});
var zGuardSessionConfigOptionSelect = zSessionConfigSelect2.and(object({ type: literal("select") })).and(object({ configId: zSessionConfigId2, name: string2() }));
var zGuardSessionConfigOptionBoolean = zSessionConfigBoolean2.and(object({ type: literal("boolean") })).and(object({ configId: zSessionConfigId2, name: string2() }));
var zGuardSessionConfigOptionCustom = object({
  configId: zSessionConfigId2,
  name: string2()
});
var zGuardAvailableCommandCommand = zCommand.and(object({ input: zAvailableCommandInput2.nullish() })).and(object({ type: literal("command") }));
var zGuardAvailableCommandSkill = zSkill.and(object({ path: zAbsolutePath.nullish() })).and(object({ type: literal("skill") }));
var zGuardAvailableCommandCustom = object({
  name: string2(),
  description: string2()
});
var zGuardAvailableCommandInputText = zTextCommandInput.and(object({ type: literal("text") }));
var zGuardStateUpdateRunning = zRunningStateUpdate2.and(object({ state: literal("running") }));
var zGuardStateUpdateIdle = zIdleStateUpdate2.and(object({ usage: zUsage2.nullish() })).and(object({ state: literal("idle") }));
var zGuardStateUpdateRequiresAction = zRequiresActionStateUpdate2.and(object({ state: literal("requires_action") }));
var zGuardStateUpdateUnknown = zUnknownStateUpdate2.and(object({ state: literal("unknown") }));
var zGuardBackgroundWorkTerminal = zBackgroundTerminal.and(object({ type: literal("terminal") }));
var zGuardBackgroundWorkToolCall = zBackgroundToolCall.and(object({ type: literal("tool_call") }));
var zGuardBackgroundWorkSubagent = zBackgroundSubagent.and(object({ type: literal("subagent") }));
var zGuardIdleStateUpdateEndTurn = object({
  stopReason: literal("end_turn")
});
var zGuardIdleStateUpdateMaxTokens = object({
  stopReason: literal("max_tokens")
});
var zGuardIdleStateUpdateMaxTurnRequests = object({
  stopReason: literal("max_turn_requests")
});
var zGuardIdleStateUpdateRefusal = object({
  stopReason: literal("refusal")
});
var zGuardIdleStateUpdateCancelled = object({
  stopReason: literal("cancelled")
});
var zGuardIdleStateUpdateError = zErrorStopReason2.and(object({ error: zError2.nullish() })).and(object({ stopReason: literal("error") }));
var zGuardIdleStateUpdateNone = object({ stopReason: _null3().optional() });
var zGuardSessionUpdateUserMessageChunk = zContentChunk2.and(object({ sessionUpdate: literal("user_message_chunk") }));
var zGuardSessionUpdateUserMessage = zUserMessage.and(object({ sessionUpdate: literal("user_message") }));
var zGuardSessionUpdateAgentMessageChunk = zContentChunk2.and(object({ sessionUpdate: literal("agent_message_chunk") }));
var zGuardSessionUpdateAgentMessage = zAgentMessage.and(object({ sessionUpdate: literal("agent_message") }));
var zGuardSessionUpdateAgentThoughtChunk = zContentChunk2.and(object({ sessionUpdate: literal("agent_thought_chunk") }));
var zGuardSessionUpdateAgentThought = zAgentThought.and(object({ sessionUpdate: literal("agent_thought") }));
var zGuardSessionUpdateStateUpdate = zStateUpdate2.and(object({ sessionUpdate: literal("state_update") }));
var zGuardSessionUpdateToolCallContentChunk = zToolCallContentChunk.and(object({ sessionUpdate: literal("tool_call_content_chunk") }));
var zGuardSessionUpdateToolCallUpdate = zToolCallUpdate2.and(object({
  kind: zToolKind2.nullish(),
  status: zToolCallStatus2.nullish(),
  capabilities: zToolCallCapabilities.nullish()
})).and(object({ sessionUpdate: literal("tool_call_update") }));
var zGuardSessionUpdateTerminalUpdate = zTerminalUpdate.and(object({
  cwd: zAbsolutePath.nullish(),
  output: zTerminalOutput.nullish(),
  exitStatus: zTerminalExitStatus2.nullish(),
  size: zTerminalSize.nullish(),
  capabilities: zTerminalCapabilities.nullish()
})).and(object({ sessionUpdate: literal("terminal_update") }));
var zGuardSessionUpdateTerminalOutputChunk = zTerminalOutputChunk.and(object({ sessionUpdate: literal("terminal_output_chunk") }));
var zGuardSessionUpdatePlanUpdate = zPlanUpdate2.and(object({ sessionUpdate: literal("plan_update") }));
var zGuardSessionUpdatePlanRemoved = zPlanRemoved2.and(object({ sessionUpdate: literal("plan_removed") }));
var zGuardSessionUpdateAvailableCommandsUpdate = zAvailableCommandsUpdate2.and(object({ sessionUpdate: literal("available_commands_update") }));
var zGuardSessionUpdateConfigOptionUpdate = zConfigOptionUpdate2.and(object({ sessionUpdate: literal("config_option_update") }));
var zGuardSessionUpdateSessionInfoUpdate = zSessionInfoUpdate2.and(object({ sessionUpdate: literal("session_info_update") }));
var zGuardSessionUpdateUsageUpdate = zUsageUpdate2.and(object({ cost: zCost2.nullish() })).and(object({ sessionUpdate: literal("usage_update") }));
var zGuardSessionUpdateNotice = zNotice2.and(object({ sessionUpdate: literal("notice") }));
var zGuardSessionUpdateCompactionUpdate = zCompactionUpdate2.and(object({ status: zCompactionStatus2.nullish() })).and(object({ sessionUpdate: literal("compaction_update") }));
var zGuardSessionUpdateCompactionSummaryChunk = zCompactionSummaryChunk2.and(object({ sessionUpdate: literal("compaction_summary_chunk") }));
var zGuardSessionUpdateReplayComplete = zReplayComplete.and(object({ sessionUpdate: literal("replay_complete") }));
var zGuardSessionUpdatePromptSuggestionsUpdate = zPromptSuggestionsUpdate2.and(object({ sessionUpdate: literal("prompt_suggestions_update") }));
var zGuardSessionUpdateCursorUpdate = zCursorUpdate2.and(object({ capabilities: zCursorCapabilities2.nullish() })).and(object({ sessionUpdate: literal("cursor_update") }));
var zGuardSessionUpdateSessionRewound = zSessionRewound2.and(object({ sessionUpdate: literal("session_rewound") }));
var zGuardSessionUpdateSubagentUpdate = zSubagentUpdate2.and(object({
  capabilities: zSubagentSessionCapabilities2.nullish(),
  state: zStateUpdate2.nullish()
})).and(object({ sessionUpdate: literal("subagent_update") }));
var zGuardSessionUpdateSessionMessage = zSessionMessage2.and(object({
  senderSessionId: zSessionId2.nullish(),
  recipientSessionId: zSessionId2.nullish(),
  senderMessageId: zMessageId2.nullish(),
  recipientMessageId: zMessageId2.nullish()
})).and(object({ sessionUpdate: literal("session_message") }));
var zGuardSessionUpdateSessionMessageChunk = zSessionMessageChunk2.and(object({ sessionUpdate: literal("session_message_chunk") }));
var zGuardPlanUpdateContentItems = zPlanItems2.and(object({ type: literal("items") }));
var zGuardPlanUpdateContentMarkdown = zPlanMarkdown2.and(object({ path: zAbsolutePath.nullish() })).and(object({ type: literal("markdown") }));
var zGuardPlanUpdateContentCustom = object({ planId: zPlanId2 });
var zGuardCursorAnchorUserMessage = zCursorMessageAnchor2.and(object({ type: literal("user_message") }));
var zGuardCursorAnchorAgentMessage = zCursorMessageAnchor2.and(object({ type: literal("agent_message") }));
var zGuardCursorAnchorAgentThought = zCursorMessageAnchor2.and(object({ type: literal("agent_thought") }));
var zGuardCursorAnchorSessionMessage = zCursorMessageAnchor2.and(object({ type: literal("session_message") }));
var zGuardCursorAnchorToolCall = zCursorToolCallAnchor2.and(object({ type: literal("tool_call") }));
var zGuardCursorAnchorCompaction = zCursorCompactionAnchor2.and(object({ type: literal("compaction") }));
var zGuardMcpServerHttp = zMcpServerHttp2.and(object({ type: literal("http") }));
var zGuardMcpServerAcp = zMcpServerAcp2.and(object({ type: literal("acp") }));
var zGuardMcpServerStdio = zMcpServerStdio2.and(object({ type: literal("stdio") }));
var zGuardInitialSessionConfigOptionId = object({ type: literal("id") }).and(object({ value: zSessionConfigValueId2 })).and(object({ configId: zSessionConfigId2 }));
var zGuardInitialSessionConfigOptionBoolean = object({ type: literal("boolean") }).and(object({ value: boolean2() })).and(object({ configId: zSessionConfigId2 }));
var zGuardInitialSessionConfigOptionCustom = object({ value: unknown() }).and(object({ configId: zSessionConfigId2 }));
var zGuardReplayFromStart = zReplayFromStart.and(object({ type: literal("start") }));
var zGuardSetSessionConfigOptionRequestId = object({ type: literal("id") }).and(object({ value: zSessionConfigValueId2 })).and(object({
  sessionId: zSessionId2,
  configId: zSessionConfigId2
}));
var zGuardSetSessionConfigOptionRequestBoolean = object({ type: literal("boolean") }).and(object({ value: boolean2() })).and(object({
  sessionId: zSessionId2,
  configId: zSessionConfigId2
}));
var zGuardSetSessionConfigOptionRequestCustom = object({ value: unknown() }).and(object({
  sessionId: zSessionId2,
  configId: zSessionConfigId2
}));
var zGuardRequestPermissionOutcomeCancelled = zCancelledPermissionOutcome.and(object({ outcome: literal("cancelled") }));
var zGuardRequestPermissionOutcomeSelected = zSelectedPermissionOutcome2.and(object({ outcome: literal("selected") }));
var zGuardCreateElicitationResponseAccept = zElicitationAcceptAction2.and(object({ action: literal("accept") }));
var zGuardCreateElicitationResponseDecline = object({
  action: literal("decline")
});
var zGuardCreateElicitationResponseCancel = object({
  action: literal("cancel")
});
var RequestPermissionSubject = {
  /** Narrow to the `tool_call` variant, validating its payload. */
  isToolCall(value) {
    return tagOf(value, "type") === "tool_call" && zGuardRequestPermissionSubjectToolCall.safeParse(value).success;
  },
  /** Narrow to the `command` variant, validating its payload. */
  isCommand(value) {
    return tagOf(value, "type") === "command" && zGuardRequestPermissionSubjectCommand.safeParse(value).success;
  },
  /**
   * Narrow to a custom or future variant: the `type` tag matches no known variant.
   *
   * TypeScript keeps the known variants in the narrowed union (they are
   * structural subtypes of the catch-all), so read vendor payload keys
   * via a widening cast: `(value as Record<string, unknown>).someKey`.
   */
  isCustom(value) {
    const tag = tagOf(value, "type");
    return typeof tag === "string" && !["command", "tool_call"].includes(tag);
  }
};
var ContentBlock = {
  /** Narrow to the `text` variant, validating its payload. */
  isText(value) {
    return tagOf(value, "type") === "text" && zGuardContentBlockText.safeParse(value).success;
  },
  /** Narrow to the `image` variant, validating its payload. */
  isImage(value) {
    return tagOf(value, "type") === "image" && zGuardContentBlockImage.safeParse(value).success;
  },
  /** Narrow to the `audio` variant, validating its payload. */
  isAudio(value) {
    return tagOf(value, "type") === "audio" && zGuardContentBlockAudio.safeParse(value).success;
  },
  /** Narrow to the `resource_link` variant, validating its payload. */
  isResourceLink(value) {
    return tagOf(value, "type") === "resource_link" && zGuardContentBlockResourceLink.safeParse(value).success;
  },
  /** Narrow to the `resource` variant, validating its payload. */
  isResource(value) {
    return tagOf(value, "type") === "resource" && zGuardContentBlockResource.safeParse(value).success;
  },
  /** Narrow to the `skill` variant, validating its payload. */
  isSkill(value) {
    return tagOf(value, "type") === "skill" && zGuardContentBlockSkill.safeParse(value).success;
  },
  /**
   * Narrow to a custom or future variant: the `type` tag matches no known variant.
   *
   * TypeScript keeps the known variants in the narrowed union (they are
   * structural subtypes of the catch-all), so read vendor payload keys
   * via a widening cast: `(value as Record<string, unknown>).someKey`.
   */
  isCustom(value) {
    const tag = tagOf(value, "type");
    return typeof tag === "string" && ![
      "audio",
      "image",
      "resource",
      "resource_link",
      "skill",
      "text"
    ].includes(tag);
  }
};
var StateUpdate = {
  /** Narrow to the `running` variant, validating its payload. */
  isRunning(value) {
    return tagOf(value, "state") === "running" && zGuardStateUpdateRunning.safeParse(value).success;
  },
  /** Narrow to the `idle` variant, validating its payload. */
  isIdle(value) {
    return tagOf(value, "state") === "idle" && zGuardStateUpdateIdle.safeParse(value).success;
  },
  /** Narrow to the `requires_action` variant, validating its payload. */
  isRequiresAction(value) {
    return tagOf(value, "state") === "requires_action" && zGuardStateUpdateRequiresAction.safeParse(value).success;
  },
  /** Narrow to the `unknown` variant, validating its payload. */
  isUnknown(value) {
    return tagOf(value, "state") === "unknown" && zGuardStateUpdateUnknown.safeParse(value).success;
  },
  /**
   * Narrow to a custom or future variant: the `state` tag matches no known variant.
   *
   * TypeScript keeps the known variants in the narrowed union (they are
   * structural subtypes of the catch-all), so read vendor payload keys
   * via a widening cast: `(value as Record<string, unknown>).someKey`.
   */
  isCustom(value) {
    const tag = tagOf(value, "state");
    return typeof tag === "string" && !["idle", "requires_action", "running", "unknown"].includes(tag);
  }
};
var BackgroundWork = {
  /** Narrow to the `terminal` variant, validating its payload. */
  isTerminal(value) {
    return tagOf(value, "type") === "terminal" && zGuardBackgroundWorkTerminal.safeParse(value).success;
  },
  /** Narrow to the `tool_call` variant, validating its payload. */
  isToolCall(value) {
    return tagOf(value, "type") === "tool_call" && zGuardBackgroundWorkToolCall.safeParse(value).success;
  },
  /** Narrow to the `subagent` variant, validating its payload. */
  isSubagent(value) {
    return tagOf(value, "type") === "subagent" && zGuardBackgroundWorkSubagent.safeParse(value).success;
  },
  /**
   * Narrow to a custom or future variant: the `type` tag matches no known variant.
   *
   * TypeScript keeps the known variants in the narrowed union (they are
   * structural subtypes of the catch-all), so read vendor payload keys
   * via a widening cast: `(value as Record<string, unknown>).someKey`.
   */
  isCustom(value) {
    const tag = tagOf(value, "type");
    return typeof tag === "string" && !["subagent", "terminal", "tool_call"].includes(tag);
  }
};
var SessionUpdate = {
  /** Narrow to the `user_message_chunk` variant, validating its payload. */
  isUserMessageChunk(value) {
    return tagOf(value, "sessionUpdate") === "user_message_chunk" && zGuardSessionUpdateUserMessageChunk.safeParse(value).success;
  },
  /** Narrow to the `user_message` variant, validating its payload. */
  isUserMessage(value) {
    return tagOf(value, "sessionUpdate") === "user_message" && zGuardSessionUpdateUserMessage.safeParse(value).success;
  },
  /** Narrow to the `agent_message_chunk` variant, validating its payload. */
  isAgentMessageChunk(value) {
    return tagOf(value, "sessionUpdate") === "agent_message_chunk" && zGuardSessionUpdateAgentMessageChunk.safeParse(value).success;
  },
  /** Narrow to the `agent_message` variant, validating its payload. */
  isAgentMessage(value) {
    return tagOf(value, "sessionUpdate") === "agent_message" && zGuardSessionUpdateAgentMessage.safeParse(value).success;
  },
  /** Narrow to the `agent_thought_chunk` variant, validating its payload. */
  isAgentThoughtChunk(value) {
    return tagOf(value, "sessionUpdate") === "agent_thought_chunk" && zGuardSessionUpdateAgentThoughtChunk.safeParse(value).success;
  },
  /** Narrow to the `agent_thought` variant, validating its payload. */
  isAgentThought(value) {
    return tagOf(value, "sessionUpdate") === "agent_thought" && zGuardSessionUpdateAgentThought.safeParse(value).success;
  },
  /** Narrow to the `state_update` variant, validating its payload. */
  isStateUpdate(value) {
    return tagOf(value, "sessionUpdate") === "state_update" && zGuardSessionUpdateStateUpdate.safeParse(value).success;
  },
  /** Narrow to the `tool_call_content_chunk` variant, validating its payload. */
  isToolCallContentChunk(value) {
    return tagOf(value, "sessionUpdate") === "tool_call_content_chunk" && zGuardSessionUpdateToolCallContentChunk.safeParse(value).success;
  },
  /** Narrow to the `tool_call_update` variant, validating its payload. */
  isToolCallUpdate(value) {
    return tagOf(value, "sessionUpdate") === "tool_call_update" && zGuardSessionUpdateToolCallUpdate.safeParse(value).success;
  },
  /** Narrow to the `terminal_update` variant, validating its payload. */
  isTerminalUpdate(value) {
    return tagOf(value, "sessionUpdate") === "terminal_update" && zGuardSessionUpdateTerminalUpdate.safeParse(value).success;
  },
  /** Narrow to the `terminal_output_chunk` variant, validating its payload. */
  isTerminalOutputChunk(value) {
    return tagOf(value, "sessionUpdate") === "terminal_output_chunk" && zGuardSessionUpdateTerminalOutputChunk.safeParse(value).success;
  },
  /** Narrow to the `plan_update` variant, validating its payload. */
  isPlanUpdate(value) {
    return tagOf(value, "sessionUpdate") === "plan_update" && zGuardSessionUpdatePlanUpdate.safeParse(value).success;
  },
  /** Narrow to the `plan_removed` variant, validating its payload. */
  isPlanRemoved(value) {
    return tagOf(value, "sessionUpdate") === "plan_removed" && zGuardSessionUpdatePlanRemoved.safeParse(value).success;
  },
  /** Narrow to the `available_commands_update` variant, validating its payload. */
  isAvailableCommandsUpdate(value) {
    return tagOf(value, "sessionUpdate") === "available_commands_update" && zGuardSessionUpdateAvailableCommandsUpdate.safeParse(value).success;
  },
  /** Narrow to the `config_option_update` variant, validating its payload. */
  isConfigOptionUpdate(value) {
    return tagOf(value, "sessionUpdate") === "config_option_update" && zGuardSessionUpdateConfigOptionUpdate.safeParse(value).success;
  },
  /** Narrow to the `session_info_update` variant, validating its payload. */
  isSessionInfoUpdate(value) {
    return tagOf(value, "sessionUpdate") === "session_info_update" && zGuardSessionUpdateSessionInfoUpdate.safeParse(value).success;
  },
  /** Narrow to the `usage_update` variant, validating its payload. */
  isUsageUpdate(value) {
    return tagOf(value, "sessionUpdate") === "usage_update" && zGuardSessionUpdateUsageUpdate.safeParse(value).success;
  },
  /** Narrow to the `notice` variant, validating its payload. */
  isNotice(value) {
    return tagOf(value, "sessionUpdate") === "notice" && zGuardSessionUpdateNotice.safeParse(value).success;
  },
  /** Narrow to the `compaction_update` variant, validating its payload. */
  isCompactionUpdate(value) {
    return tagOf(value, "sessionUpdate") === "compaction_update" && zGuardSessionUpdateCompactionUpdate.safeParse(value).success;
  },
  /** Narrow to the `compaction_summary_chunk` variant, validating its payload. */
  isCompactionSummaryChunk(value) {
    return tagOf(value, "sessionUpdate") === "compaction_summary_chunk" && zGuardSessionUpdateCompactionSummaryChunk.safeParse(value).success;
  },
  /** Narrow to the `replay_complete` variant, validating its payload. */
  isReplayComplete(value) {
    return tagOf(value, "sessionUpdate") === "replay_complete" && zGuardSessionUpdateReplayComplete.safeParse(value).success;
  },
  /** Narrow to the `prompt_suggestions_update` variant, validating its payload. */
  isPromptSuggestionsUpdate(value) {
    return tagOf(value, "sessionUpdate") === "prompt_suggestions_update" && zGuardSessionUpdatePromptSuggestionsUpdate.safeParse(value).success;
  },
  /** Narrow to the `cursor_update` variant, validating its payload. */
  isCursorUpdate(value) {
    return tagOf(value, "sessionUpdate") === "cursor_update" && zGuardSessionUpdateCursorUpdate.safeParse(value).success;
  },
  /** Narrow to the `session_rewound` variant, validating its payload. */
  isSessionRewound(value) {
    return tagOf(value, "sessionUpdate") === "session_rewound" && zGuardSessionUpdateSessionRewound.safeParse(value).success;
  },
  /** Narrow to the `subagent_update` variant, validating its payload. */
  isSubagentUpdate(value) {
    return tagOf(value, "sessionUpdate") === "subagent_update" && zGuardSessionUpdateSubagentUpdate.safeParse(value).success;
  },
  /** Narrow to the `session_message` variant, validating its payload. */
  isSessionMessage(value) {
    return tagOf(value, "sessionUpdate") === "session_message" && zGuardSessionUpdateSessionMessage.safeParse(value).success;
  },
  /** Narrow to the `session_message_chunk` variant, validating its payload. */
  isSessionMessageChunk(value) {
    return tagOf(value, "sessionUpdate") === "session_message_chunk" && zGuardSessionUpdateSessionMessageChunk.safeParse(value).success;
  },
  /**
   * Narrow to a custom or future variant: the `sessionUpdate` tag matches no known variant.
   *
   * TypeScript keeps the known variants in the narrowed union (they are
   * structural subtypes of the catch-all), so read vendor payload keys
   * via a widening cast: `(value as Record<string, unknown>).someKey`.
   */
  isCustom(value) {
    const tag = tagOf(value, "sessionUpdate");
    return typeof tag === "string" && ![
      "agent_message",
      "agent_message_chunk",
      "agent_thought",
      "agent_thought_chunk",
      "available_commands_update",
      "compaction_summary_chunk",
      "compaction_update",
      "config_option_update",
      "cursor_update",
      "notice",
      "plan_removed",
      "plan_update",
      "prompt_suggestions_update",
      "replay_complete",
      "session_info_update",
      "session_message",
      "session_message_chunk",
      "session_rewound",
      "state_update",
      "subagent_update",
      "terminal_output_chunk",
      "terminal_update",
      "tool_call_content_chunk",
      "tool_call_update",
      "usage_update",
      "user_message",
      "user_message_chunk"
    ].includes(tag);
  }
};
var McpServer = {
  /** Narrow to the `http` variant, validating its payload. */
  isHttp(value) {
    return tagOf(value, "type") === "http" && zGuardMcpServerHttp.safeParse(value).success;
  },
  /** Narrow to the `acp` variant, validating its payload. */
  isAcp(value) {
    return tagOf(value, "type") === "acp" && zGuardMcpServerAcp.safeParse(value).success;
  },
  /** Narrow to the `stdio` variant, validating its payload. */
  isStdio(value) {
    return tagOf(value, "type") === "stdio" && zGuardMcpServerStdio.safeParse(value).success;
  },
  /**
   * Narrow to a custom or future variant: the `type` tag matches no known variant.
   *
   * TypeScript keeps the known variants in the narrowed union (they are
   * structural subtypes of the catch-all), so read vendor payload keys
   * via a widening cast: `(value as Record<string, unknown>).someKey`.
   */
  isCustom(value) {
    const tag = tagOf(value, "type");
    return typeof tag === "string" && !["acp", "http", "stdio"].includes(tag);
  }
};
var SetSessionConfigOptionRequest = {
  /** Narrow to the `id` variant, validating its payload. */
  isId(value) {
    return tagOf(value, "type") === "id" && zGuardSetSessionConfigOptionRequestId.safeParse(value).success;
  },
  /** Narrow to the `boolean` variant, validating its payload. */
  isBoolean(value) {
    return tagOf(value, "type") === "boolean" && zGuardSetSessionConfigOptionRequestBoolean.safeParse(value).success;
  },
  /**
   * Narrow to a custom or future variant: the `type` tag matches no known variant, with a valid payload.
   *
   * TypeScript keeps the known variants in the narrowed union (they are
   * structural subtypes of the catch-all), so read vendor payload keys
   * via a widening cast: `(value as Record<string, unknown>).someKey`.
   */
  isCustom(value) {
    const tag = tagOf(value, "type");
    return typeof tag === "string" && !["boolean", "id"].includes(tag) && zGuardSetSessionConfigOptionRequestCustom.safeParse(value).success;
  }
};
var RequestPermissionOutcome = {
  /** Narrow to the `cancelled` variant, validating its payload. */
  isCancelled(value) {
    return tagOf(value, "outcome") === "cancelled" && zGuardRequestPermissionOutcomeCancelled.safeParse(value).success;
  },
  /** Narrow to the `selected` variant, validating its payload. */
  isSelected(value) {
    return tagOf(value, "outcome") === "selected" && zGuardRequestPermissionOutcomeSelected.safeParse(value).success;
  },
  /**
   * Narrow to a custom or future variant: the `outcome` tag matches no known variant.
   *
   * TypeScript keeps the known variants in the narrowed union (they are
   * structural subtypes of the catch-all), so read vendor payload keys
   * via a widening cast: `(value as Record<string, unknown>).someKey`.
   */
  isCustom(value) {
    const tag = tagOf(value, "outcome");
    return typeof tag === "string" && !["cancelled", "selected"].includes(tag);
  }
};
var CreateElicitationResponse = {
  /** Narrow to the `accept` variant, validating its payload. */
  isAccept(value) {
    return tagOf(value, "action") === "accept" && zGuardCreateElicitationResponseAccept.safeParse(value).success;
  },
  /** Narrow to the `decline` variant, validating its payload. */
  isDecline(value) {
    return tagOf(value, "action") === "decline" && zGuardCreateElicitationResponseDecline.safeParse(value).success;
  },
  /** Narrow to the `cancel` variant, validating its payload. */
  isCancel(value) {
    return tagOf(value, "action") === "cancel" && zGuardCreateElicitationResponseCancel.safeParse(value).success;
  },
  /**
   * Narrow to a custom or future variant: the `action` tag matches no known variant.
   *
   * TypeScript keeps the known variants in the narrowed union (they are
   * structural subtypes of the catch-all), so read vendor payload keys
   * via a widening cast: `(value as Record<string, unknown>).someKey`.
   */
  isCustom(value) {
    const tag = tagOf(value, "action");
    return typeof tag === "string" && !["accept", "cancel", "decline"].includes(tag);
  }
};

// node_modules/@agentclientprotocol/sdk/dist/v2/bindings.js
function emptyObjectResponse2(response) {
  return response ?? {};
}
var knownProtocolMethods = /* @__PURE__ */ new Set([
  ...Object.values(AGENT_METHODS2),
  ...Object.values(CLIENT_METHODS2),
  ...Object.values(PROTOCOL_METHODS2)
]);
function assertV2MethodDirection(method, builtIns, kind, allowProtocolNotification = false) {
  if (Object.hasOwn(builtIns, method) || allowProtocolNotification && method === PROTOCOL_METHODS2.cancel_request) {
    return;
  }
  if (knownProtocolMethods.has(method)) {
    throw new TypeError(`ACP v2 ${kind} method '${method}' is not valid in this direction`);
  }
}
function assertUnrecognizedV2Method(method, kind) {
  if (knownProtocolMethods.has(method)) {
    throw new TypeError(`Cannot replace the built-in ACP v2 ${kind} parser for '${method}'`);
  }
}
var UNKNOWN_IMPLEMENTATION = {
  name: "unknown",
  version: "unknown"
};
function readInitializeProtocolVersion(params) {
  return received(zProtocolVersion2).parse(isPlainObject2(params) ? params["protocolVersion"] : void 0);
}
function parseV2InitializeRequest(params) {
  const protocolVersion = readInitializeProtocolVersion(params);
  if (protocolVersion < PROTOCOL_VERSION2) {
    throw RequestError.unsupportedProtocolVersion(protocolVersion, [
      PROTOCOL_VERSION2
    ]);
  }
  const lenient = protocolVersion > PROTOCOL_VERSION2 && isPlainObject2(params);
  const request = received(zInitializeRequest2).parse(lenient && !zImplementation2.safeParse(params["info"]).success ? { ...params, info: UNKNOWN_IMPLEMENTATION } : params);
  return structuredClone({
    ...request,
    protocolVersion: PROTOCOL_VERSION2
  });
}
function isPlainObject2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function normalizeOutgoingV2InitializeRequest(params) {
  const request = typeof params === "object" && params !== null && !Array.isArray(params) ? params : {};
  const outgoing = {
    ...request,
    protocolVersion: PROTOCOL_VERSION2
  };
  const parsed = parseV2InitializeRequest(outgoing);
  return {
    wire: structuredClone(outgoing),
    parsed
  };
}
function mapV2InitializeResponse(response) {
  const parsed = received(zInitializeResponse2).parse(response);
  if (parsed.protocolVersion !== PROTOCOL_VERSION2) {
    throw RequestError.invalidRequest({
      expectedProtocolVersion: PROTOCOL_VERSION2,
      receivedProtocolVersion: parsed.protocolVersion
    }, `The v2 API only supports protocol version ${PROTOCOL_VERSION2}`);
  }
  return structuredClone(parsed);
}
function serializeV2InitializeResponse(response) {
  mapV2InitializeResponse(response);
  return structuredClone(response);
}
function cloneInitialization(initialization) {
  return structuredClone(initialization);
}
function deferred() {
  let resolve8;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve8 = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve: resolve8, reject };
}
var InitializationState = class {
  phase = "uninitialized";
  request;
  snapshot;
  otherRequestSeen = false;
  attempt = deferred();
  barrier = deferred();
  constructor() {
    void this.barrier.promise.catch(() => {
    });
    this.attempt.resolve();
  }
  get status() {
    return this.phase;
  }
  get initialized() {
    return this.barrier.promise.then(() => this.attempt.promise).then(() => cloneInitialization(this.snapshot));
  }
  /**
   * Returns why `initialize` cannot start now, or `undefined` if it can.
   */
  beginError() {
    if (this.phase === "initializing") {
      return RequestError.invalidRequest("ACP v2 initialize is already in progress");
    }
    if (this.phase === "failed") {
      return RequestError.invalidRequest("ACP v2 connection initialization failed");
    }
    if (this.phase === "initialized" && this.otherRequestSeen) {
      return RequestError.invalidRequest("ACP v2 initialize must not be repeated after other requests");
    }
    return void 0;
  }
  begin(request) {
    const error2 = this.beginError();
    if (error2) {
      throw error2;
    }
    const requestSnapshot = structuredClone(request);
    this.request = requestSnapshot;
    this.phase = "initializing";
    this.attempt = deferred();
  }
  complete(response) {
    if (this.phase !== "initializing" || !this.request) {
      throw RequestError.invalidRequest("ACP v2 initialization is not in progress");
    }
    const initialization = {
      request: structuredClone(this.request),
      response: structuredClone(response)
    };
    this.snapshot = initialization;
    this.request = void 0;
    this.phase = "initialized";
    this.barrier.resolve(initialization);
    this.attempt.resolve();
  }
  /**
   * Whether an `initialize` exchange has completed, including while a repeat
   * is in progress.
   */
  get hasInitialized() {
    return this.snapshot !== void 0 && this.phase !== "failed";
  }
  /**
   * Fails the initialize attempt in progress. A failed repeat keeps the
   * previous initialization; a failed first attempt leaves the connection
   * uninitialized so `initialize` can be sent again.
   */
  failAttempt() {
    if (this.phase !== "initializing") {
      return;
    }
    this.phase = this.snapshot ? "initialized" : "uninitialized";
    this.request = void 0;
    this.attempt.resolve();
  }
  /**
   * Fails initialization for good, such as when the connection closes before
   * it was initialized. A failed repeat keeps the previous initialization.
   */
  fail(error2) {
    if (this.phase === "initializing" && this.snapshot) {
      this.failAttempt();
      return;
    }
    if (this.phase === "uninitialized" || this.phase === "initializing") {
      this.phase = "failed";
      this.request = void 0;
      this.barrier.reject(error2 ?? RequestError.invalidRequest("ACP v2 connection initialization failed"));
      this.attempt.resolve();
    }
  }
  /**
   * Records a request other than `initialize`, after which `initialize` may
   * no longer be repeated.
   */
  noteRequest() {
    if (this.phase === "initializing" || this.phase === "initialized") {
      this.otherRequestSeen = true;
    }
  }
  waitUntilInitialized(method) {
    if (this.phase === "initialized") {
      return Promise.resolve();
    }
    if (this.phase === "initializing") {
      return this.attempt.promise.then(() => this.waitUntilInitialized(method));
    }
    if (this.phase === "failed") {
      return this.barrier.promise.then(() => {
      });
    }
    return Promise.reject(initializationUnavailable(method));
  }
};
var initializationStates = /* @__PURE__ */ new WeakMap();
function initializationState(cx) {
  let state = initializationStates.get(cx);
  if (!state) {
    state = new InitializationState();
    initializationStates.set(cx, state);
    if (cx.signal.aborted) {
      state.fail(cx.signal.reason);
    } else {
      cx.signal.addEventListener("abort", () => state?.fail(cx.signal.reason), {
        once: true
      });
    }
  }
  return state;
}
function initializationUnavailable(method) {
  return RequestError.invalidRequest(`ACP v2 connection must be initialized before '${method}'`);
}
async function blockUninitializedIncoming(message) {
  return rejectIncoming(message, initializationUnavailable(message.method));
}
async function rejectIncoming(message, error2) {
  if (message.kind === "request") {
    await message.responder.respondWithError(error2);
  }
  return Handled.yes();
}
async function rejectInvalidRequestId(message) {
  if (message.kind !== "request" || isV2RequestId(message.raw.id)) {
    return void 0;
  }
  await respondWithNullId(message.responder, RequestError.invalidRequest(void 0, "ACP v2 request IDs must be strings or integers"));
  return Handled.yes();
}
async function waitUntilInitializedIncoming(message, state) {
  if (state.status === "initialized") {
    return Handled.no(message);
  }
  if (state.status === "initializing") {
    try {
      await state.waitUntilInitialized(message.method);
    } catch {
      return blockUninitializedIncoming(message);
    }
    return Handled.no(message);
  }
  return blockUninitializedIncoming(message);
}
function agentInitializationGuard() {
  return {
    async handleMessage(message, cx) {
      const invalidId = await rejectInvalidRequestId(message);
      if (invalidId) {
        return invalidId;
      }
      const state = initializationState(cx);
      if (message.kind === "notification") {
        if (message.method === PROTOCOL_METHODS2.cancel_request || !state.hasInitialized) {
          return Handled.yes();
        }
        return waitUntilInitializedIncoming(message, state);
      }
      if (message.method === AGENT_METHODS2.initialize) {
        const beginError = state.beginError();
        if (beginError) {
          return rejectIncoming(message, beginError);
        }
        state.begin(parseV2InitializeRequest(message.params));
        return Handled.no(message);
      }
      if (state.status === "initialized") {
        state.noteRequest();
        return Handled.no(message);
      }
      return blockUninitializedIncoming(message);
    },
    describe: () => "agent-initialization"
  };
}
function clientInitializationGuard() {
  return {
    async handleMessage(message, cx) {
      const invalidId = await rejectInvalidRequestId(message);
      if (invalidId) {
        return invalidId;
      }
      const state = initializationState(cx);
      if (message.kind === "notification" && message.method === PROTOCOL_METHODS2.cancel_request) {
        return Handled.yes();
      }
      return waitUntilInitializedIncoming(message, state);
    },
    describe: () => "client-initialization"
  };
}
function parseRequestResponse(spec, response) {
  return parseParams(spec.response, response);
}
function isStream2(value) {
  return typeof value === "object" && value !== null && "readable" in value && "writable" in value;
}
function memoryStreamPair2() {
  const leftToRight = new TransformStream();
  const rightToLeft = new TransformStream();
  return [
    {
      readable: rightToLeft.readable,
      writable: leftToRight.writable
    },
    {
      readable: leftToRight.readable,
      writable: rightToLeft.writable
    }
  ];
}
var MCP_TRANSPORT_CAPABILITIES = Object.keys(zMcpCapabilities2.shape).filter((key) => key !== "_meta");
function isAbsolutePath(path) {
  return /^(?:[\\/]|[A-Za-z]:[\\/])/.test(path);
}
function assertSupportedMcpServers(mcpServers, capabilities2) {
  const names = /* @__PURE__ */ new Set();
  for (const server2 of mcpServers ?? []) {
    const { name, type } = server2;
    if (typeof name === "string") {
      if (names.has(name)) {
        throw RequestError.invalidParams({ name }, `Duplicate MCP server name ${name}`);
      }
      names.add(name);
    }
    if (!MCP_TRANSPORT_CAPABILITIES.includes(type) || capabilities2?.[type] == null) {
      throw RequestError.invalidParams({ type }, `Unsupported MCP server transport ${type}`);
    }
    if (type === "stdio") {
      const { command } = server2;
      if (typeof command !== "string" || !isAbsolutePath(command)) {
        throw RequestError.invalidParams({ name, command }, `MCP server command must be an absolute path: ${String(command)}`);
      }
    }
  }
}
var startActiveSession2 = Symbol("startActiveSession");
var routeActiveSessionUpdate = Symbol("routeActiveSessionUpdate");
var AcpContext2 = class {
  cx;
  currentRequestId;
  /** @internal */
  constructor(cx, currentRequestId) {
    this.cx = cx;
    this.currentRequestId = currentRequestId;
  }
  /**
   * Validated initialize exchange, once this connection is initialized.
   */
  get initialized() {
    return initializationState(this.cx).initialized;
  }
  /** @internal */
  get initializationLifecycle() {
    return initializationState(this.cx);
  }
  /**
   * JSON-RPC id of the request currently being handled.
   *
   * This is `undefined` for notification handlers and for contexts created
   * outside an inbound request, such as `connect(...)` and `connectWith(...)`.
   */
  get requestId() {
    return this.currentRequestId;
  }
  /** @internal */
  get connectionContext() {
    return this.cx;
  }
  /** @hidden SDK helpers use this to identify the connection. */
  [connectionContextOf]() {
    return this.cx;
  }
  /** @internal */
  sendRequest(method, params, mapResponse, options) {
    return this.cx.sendRequest(method, params, mapResponse, options);
  }
  /** @internal */
  sendNotification(method, params) {
    return this.cx.sendNotification(method, params);
  }
  /** @internal */
  addDynamicHandler(handler) {
    return this.cx.addDynamicHandler(handler);
  }
};
var AgentContext2 = class _AgentContext extends AcpContext2 {
  constructor(cx, requestId) {
    super(cx, requestId);
  }
  /** @internal */
  static create(cx, requestId) {
    return new _AgentContext(cx, requestId);
  }
  request(method, params, options) {
    assertV2MethodDirection(method, clientRequestSpecsByMethod2, "request");
    const spec = clientRequestSpecsByMethod2[method];
    return this.initializationLifecycle.waitUntilInitialized(method).then(() => this.sendRequest(method, params, spec ? (response) => parseRequestResponse(spec, response) : void 0, options));
  }
  notify(method, params) {
    assertV2MethodDirection(method, clientNotificationSpecsByMethod2, "notification", true);
    return this.initializationLifecycle.waitUntilInitialized(method).then(() => this.sendNotification(method, params));
  }
};
var ClientContext2 = class _ClientContext extends AcpContext2 {
  closeOnInitializationFailure;
  constructor(cx, requestId, closeOnInitializationFailure) {
    super(cx, requestId);
    this.closeOnInitializationFailure = closeOnInitializationFailure;
  }
  /** @internal */
  static create(cx, requestId, closeOnInitializationFailure) {
    return new _ClientContext(cx, requestId, closeOnInitializationFailure);
  }
  /** @internal */
  [startActiveSession2](params, options) {
    return this.request(AGENT_METHODS2.session_new, params, options).then((response) => this.attachSession(response));
  }
  buildSession(cwdOrRequest) {
    if (typeof cwdOrRequest === "string") {
      return SessionBuilder2.create(this, {
        cwd: cwdOrRequest,
        mcpServers: []
      });
    }
    return SessionBuilder2.create(this, cwdOrRequest);
  }
  /**
   * Builds active-session helpers around a `session/new` response.
   */
  attachSession(response) {
    const updates = new AsyncQueue2();
    const closeSignal = this.connectionContext.signal;
    const failUpdatesOnClose = () => {
      updates.fail(closeSignal.reason ?? new Error("ACP connection closed"));
    };
    if (closeSignal.aborted) {
      failUpdatesOnClose();
    } else {
      closeSignal.addEventListener("abort", failUpdatesOnClose);
    }
    const registrations = [];
    const session = ActiveSession2.create(this, response, updates, registrations);
    registrations.push(sessionUpdateRouter2(this.connectionContext).attach(response, {
      enqueue: (message) => session[routeActiveSessionUpdate](message)
    }), new HandlerRegistration(() => {
      closeSignal.removeEventListener("abort", failUpdatesOnClose);
    }));
    return session;
  }
  request(method, params, options) {
    assertV2MethodDirection(method, agentRequestSpecsByMethod2, "request");
    const spec = agentRequestSpecsByMethod2[method];
    const state = this.initializationLifecycle;
    if (method === AGENT_METHODS2.initialize) {
      const { wire: request, parsed } = normalizeOutgoingV2InitializeRequest(params);
      state.begin(parsed);
      let response;
      let unusableResponse = false;
      try {
        response = this.sendRequest(method, request, (value) => {
          try {
            const parsed2 = parseRequestResponse(spec, value);
            state.complete(parsed2);
            return parsed2;
          } catch (error2) {
            unusableResponse = true;
            throw error2;
          }
        }, options);
      } catch (error2) {
        this.failInitialization(error2);
        throw error2;
      }
      void response.catch((error2) => {
        if (state.status === "initializing") {
          if (unusableResponse) {
            this.failInitialization(error2);
          } else {
            state.failAttempt();
          }
        }
      });
      return response;
    }
    state.noteRequest();
    const mapResponse = spec ? (response) => parseRequestResponse(spec, response) : void 0;
    return state.waitUntilInitialized(method).then(() => treatSessionNotFoundAsSuccess(method, this.sendRequest(method, params, mapResponse, options), () => mapResponse ? mapResponse({}) : {}));
  }
  /**
   * Fails an initialize attempt. Closes the connection unless a previous
   * initialization remains in effect.
   */
  failInitialization(error2) {
    const state = this.initializationLifecycle;
    state.fail(error2);
    if (state.status === "failed") {
      this.closeOnInitializationFailure?.(error2);
    }
  }
  notify(method, params) {
    assertV2MethodDirection(method, agentNotificationSpecsByMethod2, "notification", true);
    return this.initializationLifecycle.waitUntilInitialized(method).then(() => this.sendNotification(method, params));
  }
};
var AcpConnectionHandle2 = class {
  connection;
  constructor(connection) {
    this.connection = connection;
  }
  get initialized() {
    return initializationState(this.connection.getContext()).initialized;
  }
  get signal() {
    return this.connection.signal;
  }
  get closed() {
    return this.connection.closed;
  }
  close(error2) {
    this.connection.close(error2);
  }
};
var AgentConnectionHandle2 = class extends AcpConnectionHandle2 {
  connectHandlers;
  client;
  didStartConnectHandlers = false;
  constructor(connection, connectHandlers = []) {
    super(connection);
    this.connectHandlers = connectHandlers;
    this.client = AgentContext2.create(connection.getContext());
  }
  /** @internal */
  startConnectHandlers() {
    if (this.didStartConnectHandlers) {
      return;
    }
    this.didStartConnectHandlers = true;
    runConnectHandlers2(this, this.connectHandlers);
  }
};
var ClientConnectionHandle2 = class extends AcpConnectionHandle2 {
  connectHandlers;
  agent;
  didStartConnectHandlers = false;
  constructor(connection, connectHandlers = []) {
    super(connection);
    this.connectHandlers = connectHandlers;
    this.agent = ClientContext2.create(connection.getContext(), void 0, (error2) => connection.close(error2));
  }
  /** @internal */
  startConnectHandlers() {
    if (this.didStartConnectHandlers) {
      return;
    }
    this.didStartConnectHandlers = true;
    runConnectHandlers2(this, this.connectHandlers);
  }
};
function agentConnection2(connection, connectHandlers = []) {
  return new AgentConnectionHandle2(connection, connectHandlers);
}
function clientConnection2(connection, connectHandlers = []) {
  return new ClientConnectionHandle2(connection, connectHandlers);
}
var AsyncQueue2 = class {
  values = [];
  waiters = [];
  failed = false;
  failure;
  enqueue(value) {
    if (this.failed) {
      return;
    }
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter.resolve(value);
    } else {
      this.values.push(value);
    }
  }
  fail(error2) {
    if (this.failed) {
      return;
    }
    this.failed = true;
    this.failure = error2;
    for (const waiter of this.waiters.splice(0)) {
      waiter.reject(error2);
    }
  }
  next(signal) {
    if (signal?.aborted) {
      return Promise.reject(signal.reason);
    }
    if (this.values.length > 0) {
      return Promise.resolve(this.values.shift());
    }
    if (this.failed) {
      return Promise.reject(this.failure);
    }
    return new Promise((resolve8, reject) => {
      const cleanup = () => {
        signal?.removeEventListener("abort", onAbort);
      };
      const waiter = {
        resolve: (value) => {
          cleanup();
          resolve8(value);
        },
        reject: (error2) => {
          cleanup();
          reject(error2);
        }
      };
      const onAbort = () => {
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) {
          this.waiters.splice(index, 1);
        }
        waiter.reject(signal?.reason);
      };
      this.waiters.push(waiter);
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) {
        onAbort();
      }
    });
  }
};
function applyCancelCapability(cancellable, id, capabilities2) {
  if (capabilities2 === void 0) {
    return;
  }
  if (capabilities2?.cancel != null) {
    cancellable.add(id);
  } else {
    cancellable.delete(id);
  }
}
function cloneNewSessionRequest2(request) {
  return structuredClone(request);
}
var SessionBuilder2 = class _SessionBuilder {
  cx;
  request;
  constructor(cx, request) {
    this.cx = cx;
    this.request = cloneNewSessionRequest2(request);
  }
  /** @internal */
  static create(cx, request) {
    return new _SessionBuilder(cx, request);
  }
  /**
   * Returns the `session/new` request that will be sent.
   *
   * The returned object is a defensive copy, so mutating it does not change the
   * builder.
   */
  toRequest() {
    return cloneNewSessionRequest2(this.request);
  }
  /**
   * Replaces the additional workspace roots for this session.
   *
   * `additionalDirectories` expand the session's file-system scope without
   * changing `cwd`. Each path should be absolute.
   */
  withAdditionalDirectories(additionalDirectories) {
    this.request = {
      ...this.request,
      additionalDirectories: [...additionalDirectories]
    };
    return this;
  }
  /**
   * Adds one MCP server to the `session/new` request.
   */
  withMcpServer(mcpServer) {
    this.request = {
      ...this.request,
      mcpServers: [
        ...this.request.mcpServers ?? [],
        structuredClone(mcpServer)
      ]
    };
    return this;
  }
  /**
   * Starts the session and returns an `ActiveSession` for prompting and reading
   * updates.
   *
   * Call `dispose()` on the returned session when you no longer need update
   * routing, or use `withSession(...)` to scope disposal automatically.
   */
  async start(options) {
    return this.cx[startActiveSession2](this.toRequest(), options);
  }
  /**
   * Starts the session, runs `op`, and disposes the active-session update
   * routing when `op` finishes or throws.
   */
  async withSession(op) {
    const session = await this.start();
    try {
      return await op(session);
    } finally {
      session.dispose();
    }
  }
};
var ActiveSession2 = class _ActiveSession {
  cx;
  sessionResponse;
  updates;
  registrations;
  currentConfigOptions;
  latestBackground;
  cancellableToolCalls = /* @__PURE__ */ new Set();
  cancellableTerminals = /* @__PURE__ */ new Set();
  constructor(cx, sessionResponse2, updates, registrations) {
    this.cx = cx;
    this.sessionResponse = sessionResponse2;
    this.updates = updates;
    this.registrations = registrations;
    this.currentConfigOptions = sessionResponse2.configOptions ?? void 0;
  }
  /** @internal */
  static create(cx, sessionResponse2, updates, registrations) {
    return new _ActiveSession(cx, sessionResponse2, updates, registrations);
  }
  /**
   * Session ID returned by `session/new`.
   */
  get sessionId() {
    return this.sessionResponse.sessionId;
  }
  /**
   * Current configuration options for this session, if the agent provided any.
   *
   * Starts with the `configOptions` from `session/new`. It is replaced with the
   * full list from each `config_option_update` routed to this session (applied
   * when the notification arrives, before it is read with `nextUpdate()`) and
   * from each `setConfigOption(...)` response. Updates stop after `dispose()`.
   * `newSessionResponse.configOptions` keeps the original `session/new` value.
   */
  get configOptions() {
    return this.currentConfigOptions;
  }
  /**
   * Metadata returned when the session was created.
   */
  get meta() {
    return this.sessionResponse._meta;
  }
  /**
   * The `background` list from the latest `state_update` routed to this
   * session, or `undefined` while background work is not reported.
   *
   * Each `state_update` replaces it, applied when the notification arrives,
   * before it is read with `nextUpdate()`. `[]` means no background work is
   * running. A snapshot that omits the list, carries `null` or a malformed
   * list, or reports a state this SDK does not know resets it to `undefined`:
   * background work is unknown until a list arrives, and nothing should be
   * treated as abandoned. Updates stop after `dispose()`.
   */
  get background() {
    return this.latestBackground;
  }
  /**
   * Whether `request` is for work in the latest `background` list of this
   * session. For a request of this session, that is a listed tool call (by
   * the subject's `toolCall.toolCallId`, or a command subject's `toolCallId`)
   * or a listed terminal (by a command subject's `terminalId`). A request of
   * another session is for listed work when that session is a listed
   * `subagent`: tool call and terminal IDs are scoped to the session that
   * reports them, so its subject is not compared with this session's items.
   *
   * `session/cancel` does not cover listed work, so permission requests for
   * it stay open. For the cancelled foreground work, the Agent stops waiting
   * on its permission requests and cancels them with `$/cancel_request`, and
   * the Client dismisses each cancelled request and answers it with the
   * `cancelled` outcome. A Client may also answer a request with `cancelled`
   * right after sending `session/cancel`, without waiting for
   * `$/cancel_request`, but only when it knows the request belongs to the
   * cancelled work. A `false` result alone does not establish that: it is
   * also returned for requests without a `subject`, custom subjects, a
   * request of a child session that is not listed, such as a listed child's
   * own child, and any request while `background` is not reported. On
   * `session/close`, the Agent
   * cancels every pending permission request in the session with
   * `$/cancel_request`. When an Agent sends a permission request with
   * `cancellationSignal` and `stopWaitingOnCancel: true`, aborting the signal
   * sends `$/cancel_request` and stops waiting for the answer.
   */
  isForBackgroundWork(request) {
    const background = this.latestBackground;
    if (!background) {
      return false;
    }
    if (request.sessionId !== this.sessionId) {
      return background.some((work) => BackgroundWork.isSubagent(work) && work.sessionId === request.sessionId);
    }
    const subject = request.subject;
    if (!subject) {
      return false;
    }
    let toolCallId;
    let terminalId;
    if (RequestPermissionSubject.isToolCall(subject)) {
      toolCallId = subject.toolCall.toolCallId;
    } else if (RequestPermissionSubject.isCommand(subject)) {
      toolCallId = subject.toolCallId;
      terminalId = subject.terminalId;
    }
    return background.some((work) => toolCallId != null && BackgroundWork.isToolCall(work) && work.toolCallId === toolCallId || terminalId != null && BackgroundWork.isTerminal(work) && work.terminalId === terminalId);
  }
  /**
   * Whether the tool call currently advertises `capabilities.cancel`, from
   * the `tool_call_update` patches routed to this session.
   */
  canCancelToolCall(toolCallId) {
    return this.cancellableToolCalls.has(toolCallId);
  }
  /**
   * Whether the terminal currently advertises `capabilities.cancel`, from the
   * `terminal_update` patches routed to this session.
   */
  canCancelTerminal(terminalId) {
    return this.cancellableTerminals.has(terminalId);
  }
  /**
   * Cancels one tool call with `tool_call/cancel`.
   *
   * Rejects with a `TypeError`, without sending the request, unless the tool
   * call currently advertises `capabilities.cancel` (see
   * `canCancelToolCall`). The response means the Agent accepted the
   * cancellation, not that the work stopped. The Agent confirms it with a
   * `tool_call_update` to a final status.
   *
   * This only covers tool calls reported in this session. A subagent's tool
   * call is reported in its child session, so send
   * `methods.agent.toolCall.cancel` through `ClientContext.request` with the
   * child's `sessionId`. The tool call's own `capabilities.cancel` enables
   * that even when the child session doesn't advertise `cancel`.
   *
   * The Agent answers `-32602` once the tool call has a final status. This
   * includes a request sent again after the first one was accepted. The
   * `tool_call_update` with that status reports the outcome.
   */
  cancelToolCall(toolCallId, options) {
    if (!this.canCancelToolCall(toolCallId)) {
      return Promise.reject(new TypeError(`Tool call ${JSON.stringify(toolCallId)} does not advertise cancel`));
    }
    return this.cx.request(AGENT_METHODS2.tool_call_cancel, { sessionId: this.sessionId, toolCallId }, options);
  }
  /**
   * Stops a terminal's process with `terminal/cancel`.
   *
   * Rejects with a `TypeError`, without sending the request, unless the
   * terminal currently advertises `capabilities.cancel` (see
   * `canCancelTerminal`). The response means the Agent accepted the
   * cancellation, not that the process stopped. The Agent confirms it with a
   * `terminal_update` that sets `exitStatus`. The terminal is not released.
   *
   * This only covers terminals reported in this session. A subagent's
   * terminal is reported in its child session, so send
   * `methods.agent.terminal.cancel` through `ClientContext.request` with the
   * child's `sessionId`. The terminal's own `capabilities.cancel` enables
   * that even when the child session doesn't advertise `cancel`.
   *
   * The Agent answers `-32602` once the process has exited. This includes a
   * request sent again after the first one was accepted. The
   * `terminal_update` that sets `exitStatus` reports the outcome.
   */
  cancelTerminal(terminalId, options) {
    if (!this.canCancelTerminal(terminalId)) {
      return Promise.reject(new TypeError(`Terminal ${JSON.stringify(terminalId)} does not advertise cancel`));
    }
    return this.cx.request(AGENT_METHODS2.terminal_cancel, { sessionId: this.sessionId, terminalId }, options);
  }
  /**
   * Full response returned by `session/new`.
   */
  get newSessionResponse() {
    return this.sessionResponse;
  }
  /**
   * Sends a prompt to this session.
   *
   * Strings are converted to one text content block. A single content block is
   * wrapped in an array. A prompt must contain at least one block. The returned
   * promise resolves with the inserted user message's ID once the agent
   * inserts it into the ACP conversation, not when processing finishes.
   *
   * A prompt may be sent while the agent is working. The agent inserts it
   * right away or holds it and inserts it later, in the order received; the
   * promise stays pending until then. `session/cancel` and `session/close`
   * drop the prompts the agent has received but not inserted, and the agent
   * answers each with `-32800`. `session/cancel` does not affect a prompt
   * sent after it: the agent does not reject that prompt because a
   * cancellation is in progress, and starts its work only after it reported
   * `idle` with `stopReason: "cancelled"` for the cancelled work.
   * Aborting `options.cancellationSignal` sends `$/cancel_request` for the
   * prompt, which is best effort. An agent that honors it answers `-32800`
   * and does not insert the message. Otherwise the prompt is inserted and the
   * promise resolves with its `messageId`. An inserted prompt cannot be
   * withdrawn. Stop the work it started with `session/cancel`.
   *
   * If the response is lost, for example because the connection ended, the
   * session does not show whether the message was inserted. Pass
   * `options.idempotencyKey` to identify retries of the same submission:
   * while the agent recognizes the key, a retry resolves with the original
   * `messageId` and inserts no second message. A retry with a key the agent
   * has forgotten is a new submission. See {@link ActiveSessionPromptOptions}.
   *
   * Session updates remain independent of this request and have no fixed
   * order relative to its response; an idle `state_update` does not establish
   * that this message was processed. Rejection is reported only by this
   * promise, not by the session update queue. The agent reports the inserted
   * message with a `user_message` update that carries the same `messageId`.
   * The agent owns that message, so its content can differ from the prompt
   * you sent.
   */
  prompt(prompt, options) {
    const blocks = this.promptBlocks(prompt);
    if (blocks.length === 0) {
      return Promise.reject(new TypeError("A prompt must contain at least one content block"));
    }
    const { idempotencyKey, ...requestOptions } = options ?? {};
    return this.cx.request(AGENT_METHODS2.session_prompt, {
      sessionId: this.sessionId,
      prompt: blocks,
      ...idempotencyKey === void 0 ? {} : { idempotencyKey }
    }, requestOptions);
  }
  /**
   * Sets a configuration option for this session with
   * `session/set_config_option`.
   *
   * The response carries the agent's complete `configOptions` list, which
   * replaces `configOptions` on this session. For example,
   * `session.setConfigOption({ configId: "model", type: "id", value: "fast" })`.
   */
  async setConfigOption(request, options) {
    const response = await this.cx.request(AGENT_METHODS2.session_set_config_option, { ...request, sessionId: this.sessionId }, options);
    this.currentConfigOptions = response.configOptions;
    return response;
  }
  /**
   * Reads the next update or stop message for this session.
   *
   * Idle updates are always returned as `stop` messages, whether or not a prompt
   * is pending. Queued updates are consumed in arrival order. An abort signal
   * cancels this read without cancelling session work or discarding updates.
   */
  nextUpdate(signal) {
    return this.updates.next(signal);
  }
  /**
   * Collects agent text from the session queue until the next idle update.
   *
   * This consumes the same queue as `nextUpdate()`, including already queued
   * updates. It does not associate output or idle with any submitted prompt,
   * skip updates when a prompt is sent, or wait for a prompt to be inserted.
   * Use one reader at a time to avoid splitting the session's updates.
   * An abort signal cancels the read without cancelling session work.
   *
   * Full `agent_message` updates replace content for their `messageId`, while
   * `agent_message_chunk` updates append to it. Non-text content and other
   * update types are ignored; use `nextUpdate()` when you need them.
   */
  async readTextUntilIdle(signal) {
    const messageOrder = [];
    const messageContent = /* @__PURE__ */ new Map();
    const ensureMessage = (messageId) => {
      let content = messageContent.get(messageId);
      if (!content) {
        content = [];
        messageOrder.push(messageId);
        messageContent.set(messageId, content);
      }
      return content;
    };
    for (; ; ) {
      const message = await this.nextUpdate(signal);
      if (message.kind === "stop") {
        return messageOrder.flatMap((messageId) => messageContent.get(messageId) ?? []).filter(ContentBlock.isText).map((content) => content.text).join("");
      }
      const { update } = message;
      if (SessionUpdate.isAgentMessage(update)) {
        ensureMessage(update.messageId);
        if (update.content !== void 0) {
          messageContent.set(update.messageId, update.content ?? []);
        }
      } else if (SessionUpdate.isAgentMessageChunk(update)) {
        ensureMessage(update.messageId).push(update.content);
      }
    }
  }
  /** @internal */
  [routeActiveSessionUpdate](message) {
    const { update } = message;
    if (SessionUpdate.isConfigOptionUpdate(update)) {
      this.currentConfigOptions = update.configOptions;
    } else if (SessionUpdate.isStateUpdate(update)) {
      this.latestBackground = !StateUpdate.isCustom(update) && Array.isArray(update.background) ? update.background : void 0;
    } else if (SessionUpdate.isToolCallUpdate(update)) {
      applyCancelCapability(this.cancellableToolCalls, update.toolCallId, update.capabilities);
    } else if (SessionUpdate.isTerminalUpdate(update)) {
      applyCancelCapability(this.cancellableTerminals, update.terminalId, update.capabilities);
    }
    this.updates.enqueue(message);
  }
  /**
   * Stops routing updates to this active-session helper.
   *
   * This does not close the ACP session on the agent. Use `ClientContext`
   * session lifecycle methods when the protocol session itself should be closed
   * or deleted.
   */
  dispose() {
    for (const registration of this.registrations.splice(0)) {
      registration.dispose();
    }
    this.updates.fail(new Error("Active session disposed"));
  }
  /**
   * Supports explicit resource management with `using`.
   */
  [Symbol.dispose]() {
    this.dispose();
  }
  promptBlocks(prompt) {
    if (typeof prompt === "string") {
      return [{ type: "text", text: prompt }];
    }
    if (Array.isArray(prompt)) {
      return prompt;
    }
    return [prompt];
  }
};
function received(validator) {
  return validator;
}
function requestSpec2(method, params, response, serializeResponse) {
  return {
    method,
    // Match Rust's empty-payload handling without bypassing required fields.
    params: (value) => parseParams(params, value ?? {}),
    response,
    serializeResponse
  };
}
function notificationSpec2(method, params) {
  return { method, params };
}
function specsByMethod2(specs) {
  const byMethod = /* @__PURE__ */ Object.create(null);
  for (const spec of Object.values(specs)) {
    byMethod[spec.method] = spec;
  }
  return byMethod;
}
var agentRequestSpecs2 = {
  initialize: requestSpec2(AGENT_METHODS2.initialize, parseV2InitializeRequest, mapV2InitializeResponse, serializeV2InitializeResponse),
  loginAuth: requestSpec2(AGENT_METHODS2.auth_login, zLoginAuthRequest, zLoginAuthResponse, emptyObjectResponse2),
  unstable_listProviders: requestSpec2(AGENT_METHODS2.providers_list, zListProvidersRequest2, zListProvidersResponse2),
  unstable_setProvider: requestSpec2(AGENT_METHODS2.providers_set, zSetProviderRequest2, zSetProviderResponse2, emptyObjectResponse2),
  unstable_disableProvider: requestSpec2(AGENT_METHODS2.providers_disable, zDisableProviderRequest2, zDisableProviderResponse2, emptyObjectResponse2),
  newSession: requestSpec2(AGENT_METHODS2.session_new, received(zNewSessionRequest2), received(zNewSessionResponse2)),
  setSessionConfigOption: requestSpec2(AGENT_METHODS2.session_set_config_option, received(zSetSessionConfigOptionRequest2), received(zSetSessionConfigOptionResponse2)),
  prompt: requestSpec2(AGENT_METHODS2.session_prompt, received(zPromptRequest2), received(zPromptResponse2)),
  listSessions: requestSpec2(AGENT_METHODS2.session_list, zListSessionsRequest2, zListSessionsResponse2),
  deleteSession: requestSpec2(AGENT_METHODS2.session_delete, zDeleteSessionRequest2, zDeleteSessionResponse2, emptyObjectResponse2),
  unstable_forkSession: requestSpec2(AGENT_METHODS2.session_fork, received(zForkSessionRequest2), received(zForkSessionResponse2)),
  unstable_rewindSession: requestSpec2(AGENT_METHODS2.session_rewind, zRewindSessionRequest2, zRewindSessionResponse2, emptyObjectResponse2),
  unstable_archiveSession: requestSpec2(AGENT_METHODS2.session_archive, zArchiveSessionRequest2, zArchiveSessionResponse2, emptyObjectResponse2),
  unstable_unarchiveSession: requestSpec2(AGENT_METHODS2.session_unarchive, zUnarchiveSessionRequest2, zUnarchiveSessionResponse2, emptyObjectResponse2),
  unstable_sessionStatus: requestSpec2(AGENT_METHODS2.session_status, zSessionStatusRequest2, received(zSessionStatusResponse2)),
  unstable_sessionOptions: requestSpec2(AGENT_METHODS2.session_options, zSessionOptionsRequest2, received(zSessionOptionsResponse2)),
  setSessionTitle: requestSpec2(AGENT_METHODS2.session_set_title, zSetSessionTitleRequest2, zSetSessionTitleResponse2),
  resumeSession: requestSpec2(AGENT_METHODS2.session_resume, received(zResumeSessionRequest2), received(zResumeSessionResponse2)),
  closeSession: requestSpec2(AGENT_METHODS2.session_close, zCloseSessionRequest2, zCloseSessionResponse2, emptyObjectResponse2),
  cancelToolCall: requestSpec2(AGENT_METHODS2.tool_call_cancel, zCancelToolCallRequest, zCancelToolCallResponse, emptyObjectResponse2),
  cancelTerminal: requestSpec2(AGENT_METHODS2.terminal_cancel, zCancelTerminalRequest, zCancelTerminalResponse, emptyObjectResponse2),
  logoutAuth: requestSpec2(AGENT_METHODS2.auth_logout, zLogoutAuthRequest, zLogoutAuthResponse, emptyObjectResponse2),
  authStatus: requestSpec2(AGENT_METHODS2.auth_status, zAuthStatusRequest2, zAuthStatusResponse2),
  unstable_quotaStatus: requestSpec2(AGENT_METHODS2.quota_status, zQuotaStatusRequest2, zQuotaStatusResponse2)
};
var agentNotificationSpecs2 = {
  cancelSession: notificationSpec2(AGENT_METHODS2.session_cancel, zCancelSessionNotification),
  unstable_messageMcp: notificationSpec2(AGENT_METHODS2.mcp_message, zMessageMcpNotification2)
};
var clientRequestSpecs2 = {
  requestPermission: requestSpec2(CLIENT_METHODS2.session_request_permission, received(zRequestPermissionRequest2), received(zRequestPermissionResponse2)),
  unstable_messageMcp: requestSpec2(CLIENT_METHODS2.mcp_message, zMessageMcpRequest2, zMessageMcpResponse2),
  createElicitation: requestSpec2(CLIENT_METHODS2.elicitation_create, received(zCreateElicitationRequest2), received(zCreateElicitationResponse2))
};
var sessionUpdateParser2 = sharedParamsParser(received(zUpdateSessionNotification));
var clientNotificationSpecs2 = {
  sessionUpdate: notificationSpec2(CLIENT_METHODS2.session_update, sessionUpdateParser2),
  completeElicitation: notificationSpec2(CLIENT_METHODS2.elicitation_complete, zCompleteElicitationNotification2),
  authStatusUpdate: notificationSpec2(CLIENT_METHODS2.auth_status_update, zAuthStatusUpdateNotification2),
  unstable_quotaStatusUpdate: notificationSpec2(CLIENT_METHODS2.quota_status_update, zQuotaStatusUpdateNotification2)
};
var agentRequestSpecsByMethod2 = specsByMethod2(agentRequestSpecs2);
var agentNotificationSpecsByMethod2 = specsByMethod2(agentNotificationSpecs2);
var clientRequestSpecsByMethod2 = specsByMethod2(clientRequestSpecs2);
var clientNotificationSpecsByMethod2 = specsByMethod2(clientNotificationSpecs2);
function agentRequestContext2(params, client, signal, requestId, method) {
  return {
    method,
    params,
    requestId,
    signal,
    client
  };
}
function agentNotificationContext2(params, client, signal, method) {
  return {
    method,
    params,
    signal,
    client
  };
}
function clientRequestContext2(params, agent3, signal, requestId, method) {
  return {
    method,
    params,
    requestId,
    signal,
    agent: agent3
  };
}
function clientNotificationContext2(params, agent3, signal, method) {
  return {
    method,
    params,
    signal,
    agent: agent3
  };
}
var SessionUpdateRouter2 = class {
  activeSessions = /* @__PURE__ */ new Map();
  handleMessage(message) {
    if (message.kind !== "notification" || message.method !== CLIENT_METHODS2.session_update) {
      return Handled.no(message);
    }
    const notification = sessionUpdateParser2.parseAndShare(message.params);
    const { update } = notification;
    const isIdle = SessionUpdate.isStateUpdate(update) && StateUpdate.isIdle(update);
    const activeSessions = this.activeSessions.get(notification.sessionId);
    if (activeSessions && activeSessions.size > 0) {
      for (const session of activeSessions) {
        if (isIdle) {
          session.enqueue({
            kind: "stop",
            notification,
            update,
            stopReason: update.stopReason
          });
        } else {
          session.enqueue({
            kind: "session_update",
            notification,
            update
          });
        }
      }
    }
    return Handled.no(message);
  }
  attach(response, updates) {
    const sessions = this.activeSessions.get(response.sessionId) ?? /* @__PURE__ */ new Set();
    sessions.add(updates);
    this.activeSessions.set(response.sessionId, sessions);
    return new HandlerRegistration(() => {
      sessions.delete(updates);
      if (sessions.size === 0) {
        this.activeSessions.delete(response.sessionId);
      }
    });
  }
};
var sessionUpdateRouters2 = /* @__PURE__ */ new WeakMap();
function sessionUpdateRouter2(cx) {
  let router = sessionUpdateRouters2.get(cx);
  if (!router) {
    router = new SessionUpdateRouter2();
    sessionUpdateRouters2.set(cx, router);
  }
  return router;
}
function runConnectHandlers2(connection, handlers2) {
  for (const handler of handlers2) {
    let result;
    try {
      result = handler(connection);
    } catch (error2) {
      connection.close(error2);
      throw error2;
    }
    void Promise.resolve(result).catch((error2) => {
      connection.close(error2);
    });
  }
}
var appBuilder2 = Symbol("appBuilder");
var runAgentConnectHandlers2 = Symbol("runAgentConnectHandlers");
var runClientConnectHandlers2 = Symbol("runClientConnectHandlers");
function bridgeConnectionClose(source, peer) {
  void source.closed.then(async () => {
    if (initializationState(source.getContext()).status === "initialized") {
      await initializationState(peer.getContext()).initialized.catch(() => {
      });
    }
    peer.closeFromPeer(source.signal.reason);
  });
}
function agent2(options) {
  return new AgentApp2(options);
}
var AgentApp2 = class {
  builder = Connection.builder();
  connectHandlers = [];
  fallbackKinds = /* @__PURE__ */ new Set();
  hasInitializeHandler = false;
  constructor(options = {}) {
    this.builder.withHandler(agentInitializationGuard());
    if (options.name) {
      this.builder.name(options.name);
    }
  }
  /** @internal */
  [appBuilder2]() {
    this.assertInitializeHandler();
    return this.builder;
  }
  /** @internal */
  [runAgentConnectHandlers2](connection) {
    runConnectHandlers2(connection, this.connectHandlers);
  }
  connect(target, options = {}) {
    return this.connectConnection(target, options).connection;
  }
  /**
   * Connects this agent app to a stream or client app for the lifetime of `op`.
   *
   * The callback receives an `AgentContext` for calling client-side methods.
   * When `op` resolves or rejects, the connection is closed.
   */
  connectWith(target, op) {
    const { rawConnection, connection } = this.connectConnection(target);
    return rawConnection.runUntil(() => op(connection.client));
  }
  /**
   * Registers a handler that runs when this agent app opens a connection.
   *
   * Use this for connection-scoped work that needs to call client-side ACP
   * methods outside an inbound request handler, or to set up per-connection
   * state that the request handlers use. Requests and notifications sent
   * through `connection.client` wait until `initialize` has completed.
   *
   * Handlers are called synchronously in registration order and are not
   * awaited. A handler that throws or rejects closes the connection. When they
   * are called depends on who opens the connection:
   *
   * - `connect(...)` and `connectWith(...)` call them before the connection
   *   handles its first inbound message, and so does
   *   {@link AgentProtocolRouter.connect} when it routes to this app. Only the
   *   work a handler does before its first `await` is guaranteed to come first.
   * - The experimental `AcpServer` calls them after the client has completed
   *   `initialize`. Request handlers, including `initialize`, can run before
   *   them.
   */
  onConnect(handler) {
    this.connectHandlers.push(handler);
    return this;
  }
  onRequest(method, handlerOrParams, handler) {
    if (method === "*") {
      if (handler)
        throw new Error("Wildcard handlers receive raw params; omit the parser.");
      if (this.fallbackKinds.has("request"))
        throw new Error("A request fallback is already registered.");
      this.fallbackKinds.add("request");
      return this.request({ method }, handlerOrParams);
    }
    if (handler) {
      assertUnrecognizedV2Method(method, "request");
      return this.request({ method, params: handlerOrParams }, handler);
    }
    const spec = agentRequestSpecsByMethod2[method];
    if (!spec) {
      throw new Error(`Unknown ACP request method '${method}'. Pass a params parser for custom methods.`);
    }
    if (method === AGENT_METHODS2.initialize) {
      this.hasInitializeHandler = true;
    }
    return this.request(spec, handlerOrParams);
  }
  onNotification(method, handlerOrParams, handler) {
    if (method === "*") {
      if (handler)
        throw new Error("Wildcard handlers receive raw params; omit the parser.");
      if (this.fallbackKinds.has("notification"))
        throw new Error("A notification fallback is already registered.");
      this.fallbackKinds.add("notification");
      return this.notification({ method }, handlerOrParams);
    }
    if (handler) {
      assertUnrecognizedV2Method(method, "notification");
      return this.notification({ method, params: handlerOrParams }, handler);
    }
    const spec = agentNotificationSpecsByMethod2[method];
    if (!spec) {
      throw new Error(`Unknown ACP notification method '${method}'. Pass a params parser for custom methods.`);
    }
    return this.notification(spec, handlerOrParams);
  }
  request(spec, handler) {
    registerAppRequest(this.builder, spec, (params, cx, signal, requestId, method) => agentRequestContext2(params, AgentContext2.create(cx, requestId), signal, requestId, method), handler, spec.serializeResponse, spec.method === AGENT_METHODS2.initialize ? {
      beforeResponse: (_params, response, cx) => {
        initializationState(cx).complete(mapV2InitializeResponse(response));
      },
      onError: (cx) => initializationState(cx).failAttempt()
    } : void 0);
    return this;
  }
  notification(spec, handler) {
    registerAppNotification(this.builder, spec, (params, cx, signal, method) => agentNotificationContext2(params, AgentContext2.create(cx), signal, method), handler);
    return this;
  }
  connectConnection(target, options = {}) {
    this.assertInitializeHandler();
    if (isStream2(target)) {
      const state2 = this.openStreamConnection(target);
      if (!options.deferConnectHandlers) {
        this[runAgentConnectHandlers2](state2.connection);
      }
      return state2;
    }
    const [thisStream, peerStream] = memoryStreamPair2();
    const peerRawConnection = target[appBuilder2]().connect(peerStream);
    const peerConnection = clientConnection2(peerRawConnection);
    const state = this.openStreamConnection(thisStream);
    bridgeConnectionClose(state.rawConnection, peerRawConnection);
    bridgeConnectionClose(peerRawConnection, state.rawConnection);
    try {
      target[runClientConnectHandlers2](peerConnection);
      this[runAgentConnectHandlers2](state.connection);
    } catch (error2) {
      peerConnection.close(error2);
      state.connection.close(error2);
      throw error2;
    }
    return state;
  }
  openStreamConnection(stream2) {
    const rawConnection = this.builder.connect(stream2);
    return {
      rawConnection,
      connection: agentConnection2(rawConnection, this.connectHandlers)
    };
  }
  assertInitializeHandler() {
    if (!this.hasInitializeHandler) {
      throw new Error("AgentApp requires an initialize request handler before connecting");
    }
  }
};
var ClientApp2 = class {
  builder = Connection.builder();
  connectHandlers = [];
  fallbackKinds = /* @__PURE__ */ new Set();
  constructor(options = {}) {
    if (options.name) {
      this.builder.name(options.name);
    }
    this.builder.withHandler(clientInitializationGuard());
    this.builder.withHandler({
      handleMessage: (message, cx) => sessionUpdateRouter2(cx).handleMessage(message),
      describe: () => "client-session-update-router"
    });
  }
  /** @internal */
  [appBuilder2]() {
    return this.builder;
  }
  /** @internal */
  [runClientConnectHandlers2](connection) {
    runConnectHandlers2(connection, this.connectHandlers);
  }
  connect(target) {
    return this.connectConnection(target).connection;
  }
  /**
   * Connects this client app to a stream or agent app for the lifetime of `op`.
   *
   * The callback receives a `ClientContext` for calling agent-side methods.
   * When `op` resolves or rejects, the connection is closed.
   */
  connectWith(target, op) {
    const { rawConnection, connection } = this.connectConnection(target);
    return rawConnection.runUntil(() => op(connection.agent));
  }
  /**
   * Registers a handler that runs when this client app opens a connection.
   *
   * Use this for connection-scoped work that needs to call agent-side ACP
   * methods outside an inbound request handler.
   */
  onConnect(handler) {
    this.connectHandlers.push(handler);
    return this;
  }
  onRequest(method, handlerOrParams, handler) {
    if (method === "*") {
      if (handler)
        throw new Error("Wildcard handlers receive raw params; omit the parser.");
      if (this.fallbackKinds.has("request"))
        throw new Error("A request fallback is already registered.");
      this.fallbackKinds.add("request");
      return this.request({ method }, handlerOrParams);
    }
    if (handler) {
      assertUnrecognizedV2Method(method, "request");
      return this.request({ method, params: handlerOrParams }, handler);
    }
    const spec = clientRequestSpecsByMethod2[method];
    if (!spec) {
      throw new Error(`Unknown ACP request method '${method}'. Pass a params parser for custom methods.`);
    }
    return this.request(spec, handlerOrParams);
  }
  onNotification(method, handlerOrParams, handler) {
    if (method === "*") {
      if (handler)
        throw new Error("Wildcard handlers receive raw params; omit the parser.");
      if (this.fallbackKinds.has("notification"))
        throw new Error("A notification fallback is already registered.");
      this.fallbackKinds.add("notification");
      return this.notification({ method }, handlerOrParams);
    }
    if (handler) {
      assertUnrecognizedV2Method(method, "notification");
      return this.notification({ method, params: handlerOrParams }, handler);
    }
    const spec = clientNotificationSpecsByMethod2[method];
    if (!spec) {
      throw new Error(`Unknown ACP notification method '${method}'. Pass a params parser for custom methods.`);
    }
    return this.notification(spec, handlerOrParams);
  }
  request(spec, handler) {
    registerAppRequest(this.builder, spec, (params, cx, signal, requestId, method) => clientRequestContext2(params, ClientContext2.create(cx, requestId), signal, requestId, method), handler, spec.serializeResponse);
    return this;
  }
  notification(spec, handler) {
    registerAppNotification(this.builder, spec, (params, cx, signal, method) => clientNotificationContext2(params, ClientContext2.create(cx), signal, method), handler);
    return this;
  }
  connectConnection(target) {
    if (isStream2(target)) {
      const state2 = this.openStreamConnection(target);
      this[runClientConnectHandlers2](state2.connection);
      return state2;
    }
    const [thisStream, peerStream] = memoryStreamPair2();
    const peerRawConnection = target[appBuilder2]().connect(peerStream);
    const peerConnection = agentConnection2(peerRawConnection);
    const state = this.openStreamConnection(thisStream);
    bridgeConnectionClose(state.rawConnection, peerRawConnection);
    bridgeConnectionClose(peerRawConnection, state.rawConnection);
    try {
      target[runAgentConnectHandlers2](peerConnection);
      this[runClientConnectHandlers2](state.connection);
    } catch (error2) {
      peerConnection.close(error2);
      state.connection.close(error2);
      throw error2;
    }
    return state;
  }
  openStreamConnection(stream2) {
    const rawConnection = this.builder.connect(stream2);
    return {
      rawConnection,
      connection: clientConnection2(rawConnection, this.connectHandlers)
    };
  }
};

// node_modules/@agentclientprotocol/sdk/dist/v2/methods.js
var methods2 = {
  agent: {
    initialize: AGENT_METHODS2.initialize,
    auth: {
      login: AGENT_METHODS2.auth_login,
      logout: AGENT_METHODS2.auth_logout,
      status: AGENT_METHODS2.auth_status
    },
    quota: {
      status: AGENT_METHODS2.quota_status
    },
    providers: {
      list: AGENT_METHODS2.providers_list,
      set: AGENT_METHODS2.providers_set,
      disable: AGENT_METHODS2.providers_disable
    },
    session: {
      new: AGENT_METHODS2.session_new,
      list: AGENT_METHODS2.session_list,
      delete: AGENT_METHODS2.session_delete,
      fork: AGENT_METHODS2.session_fork,
      rewind: AGENT_METHODS2.session_rewind,
      archive: AGENT_METHODS2.session_archive,
      unarchive: AGENT_METHODS2.session_unarchive,
      status: AGENT_METHODS2.session_status,
      options: AGENT_METHODS2.session_options,
      setTitle: AGENT_METHODS2.session_set_title,
      resume: AGENT_METHODS2.session_resume,
      close: AGENT_METHODS2.session_close,
      setConfigOption: AGENT_METHODS2.session_set_config_option,
      prompt: AGENT_METHODS2.session_prompt,
      cancel: AGENT_METHODS2.session_cancel
    },
    toolCall: {
      cancel: AGENT_METHODS2.tool_call_cancel
    },
    terminal: {
      cancel: AGENT_METHODS2.terminal_cancel
    },
    mcp: {
      message: AGENT_METHODS2.mcp_message
    }
  },
  client: {
    session: {
      requestPermission: CLIENT_METHODS2.session_request_permission,
      update: CLIENT_METHODS2.session_update
    },
    mcp: {
      message: CLIENT_METHODS2.mcp_message
    },
    elicitation: {
      create: CLIENT_METHODS2.elicitation_create,
      complete: CLIENT_METHODS2.elicitation_complete
    },
    auth: {
      statusUpdate: CLIENT_METHODS2.auth_status_update
    },
    quota: {
      statusUpdate: CLIENT_METHODS2.quota_status_update
    }
  },
  protocol: {
    cancelRequest: PROTOCOL_METHODS2.cancel_request
  }
};

// node_modules/@agentclientprotocol/sdk/dist/protocol-router.js
var INITIALIZE_METHOD = "initialize";
var PROTOCOL_V1 = 1;
var PROTOCOL_V2 = 2;
var MAX_PROTOCOL_VERSION = 65535;
var UNKNOWN_IMPLEMENTATION2 = {
  name: "unknown",
  version: "unknown"
};
var AgentProtocolRouter = class {
  v1;
  v2;
  /** Configures the ACP v1 agent implementation. */
  withV1(agent3) {
    this.v1 = agent3;
    return this;
  }
  /**
   * Configures the experimental draft ACP v2 agent implementation.
   *
   * @experimental
   */
  withV2(agent3) {
    this.v2 = agent3;
    return this;
  }
  /**
   * Routes one ACP transport connection.
   *
   * The returned `closed` always resolves once the routed connection ends,
   * including when the client leaves before `initialize` or routing fails.
   * When a repeated `initialize` moves the connection to the other
   * implementation, closing the previous one does not resolve `closed`.
   *
   * With `deferConnectHandlers`, implementation connect handlers wait until
   * `startConnectHandlers()` is called. After that, an implementation the
   * router connects to for a repeated `initialize` starts its handlers right
   * away.
   */
  connect(stream2, options = {}) {
    return new RoutedAgentConnection(stream2, options.deferConnectHandlers !== true, (message) => this.routeInitialize(message));
  }
  /**
   * Decides what to do with a message that arrives before the first
   * `initialize` is routed, or with a repeated `initialize`. A valid
   * `initialize` goes to an implementation, notifications and responses are
   * ignored, and anything else is rejected.
   */
  routeInitialize(message) {
    if (Array.isArray(message)) {
      return {
        reject: {
          id: null,
          error: RequestError.invalidRequest(void 0, "JSON-RPC batches are not supported")
        }
      };
    }
    if (isNotificationMessage(message) || isResponseShapedMessage(message)) {
      return { reject: void 0 };
    }
    if (!isRequestMessage(message)) {
      return {
        reject: {
          id: null,
          error: RequestError.invalidRequest("first ACP message must be an initialize request")
        }
      };
    }
    if (message.method !== INITIALIZE_METHOD) {
      return {
        reject: {
          id: message.id,
          error: RequestError.invalidRequest("first ACP request must be initialize")
        }
      };
    }
    if (!isJsonObject2(message.params)) {
      return { reject: { id: message.id, error: invalidProtocolVersion() } };
    }
    const requested = message.params["protocolVersion"];
    if (!isProtocolVersion(requested)) {
      return { reject: { id: message.id, error: invalidProtocolVersion() } };
    }
    const selected = this.selectProtocol(requested);
    if (!selected) {
      return {
        reject: {
          id: message.id,
          error: RequestError.unsupportedProtocolVersion(requested, [
            ...this.v1 ? [PROTOCOL_V1] : [],
            ...this.v2 ? [PROTOCOL_V2] : []
          ])
        }
      };
    }
    if (selected === PROTOCOL_V2 && !isV2RequestId(message.id)) {
      return {
        reject: {
          id: null,
          error: RequestError.invalidRequest(void 0, "ACP v2 request IDs must be strings or integers")
        }
      };
    }
    try {
      const params = rewriteInitializeParams(message.params, requested, selected);
      const agent3 = selected === PROTOCOL_V2 ? this.v2 : this.v1;
      return { agent: agent3, initialize: { ...message, params } };
    } catch (error2) {
      const detail = error2 instanceof Error ? error2.message : String(error2);
      return {
        reject: {
          id: message.id,
          error: RequestError.invalidParams(`invalid initialize params: ${detail}`)
        }
      };
    }
  }
  selectProtocol(requested) {
    if (this.v1 && !this.v2) {
      return PROTOCOL_V1;
    }
    if (this.v2 && requested >= PROTOCOL_V2) {
      return PROTOCOL_V2;
    }
    if (this.v1 && requested >= PROTOCOL_V1) {
      return PROTOCOL_V1;
    }
    return void 0;
  }
};
function agentProtocolRouter() {
  return new AgentProtocolRouter();
}
var RoutedAgentConnection = class {
  startRequested;
  routeInitialize;
  closed;
  /** Resolves `closed`. */
  finish = () => {
  };
  reader;
  writer;
  active;
  candidate;
  /** The forwarded `initialize` whose response the client is waiting for. */
  pending;
  /** Whether an `initialize` has succeeded. */
  initialized = false;
  /**
   * Whether the client sent a request other than `initialize` after one
   * succeeded, which ends repeats.
   */
  otherRequestSeen = false;
  constructor(stream2, startRequested, routeInitialize) {
    this.startRequested = startRequested;
    this.routeInitialize = routeInitialize;
    this.closed = new Promise((resolve8) => {
      this.finish = resolve8;
    });
    this.reader = stream2.readable.getReader();
    this.writer = stream2.writable.getWriter();
    void this.run();
  }
  startConnectHandlers() {
    if (this.startRequested) {
      return;
    }
    this.startRequested = true;
    for (const route of [this.active, this.candidate]) {
      route?.connection?.startConnectHandlers?.();
    }
  }
  async run() {
    try {
      for (; ; ) {
        let next;
        try {
          next = await this.reader.read();
        } catch (error2) {
          if (!this.active) {
            throw error2;
          }
          this.endInputs(error2);
          return;
        }
        if (next.done) {
          if (this.active) {
            this.endInputs();
          } else {
            await this.writer.close();
          }
          return;
        }
        await this.receive(next.value);
      }
    } catch (error2) {
      this.endInputs(error2);
      await this.reader.cancel(error2).catch(() => {
      });
      await this.writer.abort(error2).catch(() => {
      });
    } finally {
      this.finish();
      this.reader.releaseLock();
    }
  }
  async receive(message) {
    let route = this.candidate ?? this.active;
    if (!route || this.shouldNegotiate(message)) {
      const routed = this.routeInitialize(message);
      if ("reject" in routed) {
        if (routed.reject) {
          await this.writer.write({
            jsonrpc: "2.0",
            id: routed.reject.id,
            error: errorResponse(routed.reject.error)
          });
        }
        return;
      }
      message = routed.initialize;
      if (this.active?.agent === routed.agent) {
        route = this.active;
      } else {
        route = this.openRoute(routed.agent);
        if (this.active) {
          this.candidate = route;
        } else {
          this.active = route;
        }
      }
      this.pending = { route, id: routed.initialize.id };
    }
    await route.input.write(message).catch(() => {
    });
  }
  /**
   * Returns whether the router should negotiate `message` as a repeated
   * `initialize` instead of forwarding it. Also records a request that ends
   * repeats.
   */
  shouldNegotiate(message) {
    if (this.otherRequestSeen || !isRequestMessage(message)) {
      return false;
    }
    if (message.method !== INITIALIZE_METHOD) {
      this.otherRequestSeen = this.initialized;
      return false;
    }
    return this.pending === void 0;
  }
  /** Connects `agent` with its own input and output. */
  openRoute(agent3) {
    const inbound = new TransformStream();
    const route = {
      agent: agent3,
      input: inbound.writable.getWriter(),
      retired: false
    };
    void route.input.closed.catch((reason) => {
      if (!route.retired) {
        this.endInputs();
        void this.reader.cancel(reason).catch(() => {
        });
        this.finish();
      }
    });
    const output2 = new WritableStream({
      write: (message) => {
        if (!route.retired) {
          this.trackInitializeResponse(route, message);
          return this.writer.write(message);
        }
      },
      close: () => route.retired ? void 0 : this.writer.close(),
      abort: (reason) => route.retired ? void 0 : this.writer.abort(reason)
    });
    const connection = agent3.connect({ readable: inbound.readable, writable: output2 }, { deferConnectHandlers: true });
    route.connection = connection;
    if (this.startRequested) {
      connection?.startConnectHandlers?.();
    }
    const onClosed = () => {
      if (!route.retired) {
        this.finish();
      }
    };
    void connection?.closed?.then(onClosed, onClosed);
    return route;
  }
  /**
   * Applies the result of the pending `initialize` when the implementation
   * sends its response. This runs before the client receives the response,
   * so the client's next message is routed with the result in effect.
   */
  trackInitializeResponse(route, message) {
    const pending = this.pending;
    if (pending?.route !== route || !isResponseMessage(message) || message.id !== pending.id) {
      return;
    }
    this.pending = void 0;
    const succeeded = "result" in message;
    this.initialized ||= succeeded;
    if (route !== this.candidate) {
      return;
    }
    this.candidate = void 0;
    if (succeeded) {
      this.retire(this.active);
      this.active = route;
    } else {
      this.retire(route);
    }
  }
  /** Stops using `route` and closes its input. */
  retire(route) {
    route.retired = true;
    void route.input.close().catch(() => {
    });
  }
  /** Closes the input of each route in use, or errors it with `error`. */
  endInputs(error2) {
    for (const route of [this.active, this.candidate]) {
      if (route) {
        const ended = error2 === void 0 ? route.input.close() : route.input.abort(error2);
        void ended.catch(() => {
        });
      }
    }
  }
};
function errorResponse(error2) {
  return {
    code: error2.code,
    message: error2.message,
    ...error2.data === void 0 ? {} : { data: error2.data }
  };
}
function invalidProtocolVersion() {
  return RequestError.invalidParams("initialize.protocolVersion must be a valid ACP protocol version");
}
function isProtocolVersion(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_PROTOCOL_VERSION;
}
function rewriteInitializeParams(params, requested, selected) {
  if (selected === PROTOCOL_V1) {
    if (requested < PROTOCOL_V2) {
      return normalizeInitialize(zInitializeRequest.parse(params), PROTOCOL_V1);
    }
    const { request, hasInfo } = parseNewerV2Initialize(params);
    return v2InitializeToV1(request, hasInfo);
  }
  return normalizeInitialize(requested > PROTOCOL_V2 ? parseNewerV2Initialize(params).request : zInitializeRequest2.parse(params), PROTOCOL_V2);
}
function parseNewerV2Initialize(params) {
  const info = zImplementation2.safeParse(params["info"]);
  return {
    request: zInitializeRequest2.parse({
      ...params,
      info: info.success ? params["info"] : UNKNOWN_IMPLEMENTATION2
    }),
    hasInfo: info.success
  };
}
function normalizeInitialize(initialize, protocolVersion) {
  return canonicalJsonObject({ ...initialize, protocolVersion });
}
function v2InitializeToV1(initialize, hasInfo) {
  return canonicalJsonObject({
    protocolVersion: PROTOCOL_V1,
    clientCapabilities: v2ClientCapabilitiesToV1(initialize.capabilities),
    clientInfo: hasInfo ? initialize.info : void 0,
    _meta: initialize._meta
  });
}
function v2ClientCapabilitiesToV1(capabilities2) {
  const result = {
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
    session: { configOptions: { boolean: {} } },
    plan: {},
    auth: v2ClientAuthCapabilitiesToV1(capabilities2?.auth)
  };
  if (capabilities2?.elicitation != null) {
    result.elicitation = capabilities2.elicitation;
  }
  if (capabilities2?._meta != null) {
    result._meta = capabilities2._meta;
  }
  return result;
}
function v2ClientAuthCapabilitiesToV1(capabilities2) {
  return {
    terminal: capabilities2?.terminal != null,
    ...capabilities2?._meta == null ? {} : { _meta: capabilities2._meta }
  };
}
function canonicalJsonObject(value) {
  const result = {};
  for (const [key, member] of Object.entries(value)) {
    if (member == null) {
      continue;
    }
    if (key === "_meta") {
      result[key] = member;
      continue;
    }
    if (Array.isArray(member)) {
      if (member.length > 0) {
        result[key] = member.map(canonicalJsonValue);
      }
      continue;
    }
    result[key] = isJsonObject2(member) ? canonicalJsonObject(member) : member;
  }
  return result;
}
function canonicalJsonValue(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalJsonValue);
  }
  return isJsonObject2(value) ? canonicalJsonObject(value) : value;
}
function isJsonObject2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// src/acp/core/agent.ts
import { randomUUID as randomUUID8 } from "node:crypto";
import { isAbsolute as isAbsolute5 } from "node:path";
import { existsSync as existsSync8, unlinkSync as unlinkSync4 } from "node:fs";
import { isDeepStrictEqual } from "node:util";

// src/acp/core/contracts.ts
var AgentError = class _AgentError extends Error {
  code;
  data;
  constructor(code, message, data) {
    super(message);
    this.name = "AgentError";
    this.code = code;
    this.data = data;
  }
  static invalidParams(data, additionalMessage) {
    return new _AgentError(-32602, `Invalid params${additionalMessage ? `: ${additionalMessage}` : ""}`, data);
  }
  static internalError(data, additionalMessage) {
    return new _AgentError(-32603, `Internal error${additionalMessage ? `: ${additionalMessage}` : ""}`, data);
  }
  static authRequired(data, additionalMessage) {
    return new _AgentError(-32e3, `Authentication required${additionalMessage ? `: ${additionalMessage}` : ""}`, data);
  }
};

// src/pi-rpc/command.ts
import { readFileSync, statSync } from "node:fs";
import { platform } from "node:os";
import { dirname, extname, resolve, sep } from "node:path";
function defaultPiCommand() {
  return platform() === "win32" ? "pi.cmd" : "pi";
}
function getPiCommand(override) {
  return override ?? defaultPiCommand();
}
function resolveWindowsLauncher(cmd, cwd = process.cwd()) {
  if (platform() !== "win32") return null;
  const env = (name) => process.env[Object.keys(process.env).find((key) => key.toUpperCase() === name) ?? name];
  const dirs = /[\\/:]/.test(cmd) ? [""] : [cwd, ...(env("PATH") ?? "").split(";")];
  const extensions = extname(cmd) ? [""] : ["", ...(env("PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").split(";")];
  let launcher;
  for (const dir of dirs) {
    for (const extension of extensions) {
      const candidate = resolve(cwd, dir.replace(/^"(.*)"$/, "$1"), cmd + extension);
      try {
        if (statSync(candidate).isFile()) {
          launcher = candidate;
          break;
        }
      } catch {
      }
    }
    if (launcher) break;
  }
  if (!launcher || !/\.(cmd|bat)$/i.test(launcher)) return null;
  try {
    const text3 = readFileSync(launcher, "utf8");
    const match = /(?:^|[&|])\s*@?(?:"(?:%_prog%|[^"\r\n]*\bnode(?:\.exe)?)"|node(?:\.exe)?)\s+"([^"\r\n]+\.(?:c|m)?js)"\s+%\*\s*$/im.exec(text3);
    if (!match) return null;
    const script = match[1].replace(/%~dp0|%dp0%/gi, () => `${dirname(launcher)}${sep}`).replace(/[\\/]/g, sep);
    const scriptPath = resolve(cwd, script);
    return statSync(scriptPath).isFile() ? { command: process.execPath, args: [scriptPath] } : null;
  } catch {
    return null;
  }
}
function shouldUseShellForPiCommand(cmd) {
  if (platform() !== "win32") return false;
  const normalized = cmd.trim().toLowerCase();
  return normalized.endsWith(".cmd") || normalized.endsWith(".bat");
}

// src/acp/core/auth.ts
var PI_SETUP_METHOD_ID = "pi_terminal_login";
function getAuthMethods(opts) {
  if (!opts?.supportsTerminalAuthMeta) return [];
  const cmd = getPiCommand(process.env.PI_ACP_PI_COMMAND);
  const launch = resolveWindowsLauncher(cmd) ?? { command: cmd, args: [] };
  return [{
    id: PI_SETUP_METHOD_ID,
    name: "Launch pi in the terminal",
    description: "Start pi in an interactive terminal to configure API keys or login",
    _meta: { "terminal-auth": { ...launch, label: "Launch pi" } }
  }];
}

// src/pi-rpc/process.ts
var import_cross_spawn2 = __toESM(require_cross_spawn(), 1);
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

// node_modules/zod/v3/external.js
var external_exports = {};
__export(external_exports, {
  BRAND: () => BRAND,
  DIRTY: () => DIRTY,
  EMPTY_PATH: () => EMPTY_PATH,
  INVALID: () => INVALID,
  NEVER: () => NEVER2,
  OK: () => OK,
  ParseStatus: () => ParseStatus,
  Schema: () => ZodType2,
  ZodAny: () => ZodAny,
  ZodArray: () => ZodArray2,
  ZodBigInt: () => ZodBigInt,
  ZodBoolean: () => ZodBoolean2,
  ZodBranded: () => ZodBranded,
  ZodCatch: () => ZodCatch2,
  ZodDate: () => ZodDate,
  ZodDefault: () => ZodDefault2,
  ZodDiscriminatedUnion: () => ZodDiscriminatedUnion,
  ZodEffects: () => ZodEffects,
  ZodEnum: () => ZodEnum2,
  ZodError: () => ZodError2,
  ZodFirstPartyTypeKind: () => ZodFirstPartyTypeKind,
  ZodFunction: () => ZodFunction,
  ZodIntersection: () => ZodIntersection2,
  ZodIssueCode: () => ZodIssueCode,
  ZodLazy: () => ZodLazy,
  ZodLiteral: () => ZodLiteral2,
  ZodMap: () => ZodMap,
  ZodNaN: () => ZodNaN,
  ZodNativeEnum: () => ZodNativeEnum,
  ZodNever: () => ZodNever2,
  ZodNull: () => ZodNull2,
  ZodNullable: () => ZodNullable2,
  ZodNumber: () => ZodNumber2,
  ZodObject: () => ZodObject2,
  ZodOptional: () => ZodOptional2,
  ZodParsedType: () => ZodParsedType,
  ZodPipeline: () => ZodPipeline,
  ZodPromise: () => ZodPromise,
  ZodReadonly: () => ZodReadonly2,
  ZodRecord: () => ZodRecord2,
  ZodSchema: () => ZodType2,
  ZodSet: () => ZodSet,
  ZodString: () => ZodString2,
  ZodSymbol: () => ZodSymbol,
  ZodTransformer: () => ZodEffects,
  ZodTuple: () => ZodTuple,
  ZodType: () => ZodType2,
  ZodUndefined: () => ZodUndefined,
  ZodUnion: () => ZodUnion2,
  ZodUnknown: () => ZodUnknown2,
  ZodVoid: () => ZodVoid,
  addIssueToContext: () => addIssueToContext,
  any: () => anyType,
  array: () => arrayType,
  bigint: () => bigIntType,
  boolean: () => booleanType,
  coerce: () => coerce,
  custom: () => custom,
  date: () => dateType,
  datetimeRegex: () => datetimeRegex,
  defaultErrorMap: () => en_default2,
  discriminatedUnion: () => discriminatedUnionType,
  effect: () => effectsType,
  enum: () => enumType,
  function: () => functionType,
  getErrorMap: () => getErrorMap,
  getParsedType: () => getParsedType2,
  instanceof: () => instanceOfType,
  intersection: () => intersectionType,
  isAborted: () => isAborted,
  isAsync: () => isAsync,
  isDirty: () => isDirty,
  isValid: () => isValid,
  late: () => late,
  lazy: () => lazyType,
  literal: () => literalType,
  makeIssue: () => makeIssue,
  map: () => mapType,
  nan: () => nanType,
  nativeEnum: () => nativeEnumType,
  never: () => neverType,
  null: () => nullType,
  nullable: () => nullableType,
  number: () => numberType,
  object: () => objectType,
  objectUtil: () => objectUtil,
  oboolean: () => oboolean,
  onumber: () => onumber,
  optional: () => optionalType,
  ostring: () => ostring,
  pipeline: () => pipelineType,
  preprocess: () => preprocessType,
  promise: () => promiseType,
  quotelessJson: () => quotelessJson,
  record: () => recordType,
  set: () => setType,
  setErrorMap: () => setErrorMap,
  strictObject: () => strictObjectType,
  string: () => stringType,
  symbol: () => symbolType,
  transformer: () => effectsType,
  tuple: () => tupleType,
  undefined: () => undefinedType,
  union: () => unionType,
  unknown: () => unknownType,
  util: () => util,
  void: () => voidType
});

// node_modules/zod/v3/helpers/util.js
var util;
(function(util2) {
  util2.assertEqual = (_) => {
  };
  function assertIs2(_arg) {
  }
  util2.assertIs = assertIs2;
  function assertNever2(_x) {
    throw new Error();
  }
  util2.assertNever = assertNever2;
  util2.arrayToEnum = (items) => {
    const obj = {};
    for (const item of items) {
      obj[item] = item;
    }
    return obj;
  };
  util2.getValidEnumValues = (obj) => {
    const validKeys = util2.objectKeys(obj).filter((k) => typeof obj[obj[k]] !== "number");
    const filtered = {};
    for (const k of validKeys) {
      filtered[k] = obj[k];
    }
    return util2.objectValues(filtered);
  };
  util2.objectValues = (obj) => {
    return util2.objectKeys(obj).map(function(e) {
      return obj[e];
    });
  };
  util2.objectKeys = typeof Object.keys === "function" ? (obj) => Object.keys(obj) : (object2) => {
    const keys = [];
    for (const key in object2) {
      if (Object.prototype.hasOwnProperty.call(object2, key)) {
        keys.push(key);
      }
    }
    return keys;
  };
  util2.find = (arr, checker) => {
    for (const item of arr) {
      if (checker(item))
        return item;
    }
    return void 0;
  };
  util2.isInteger = typeof Number.isInteger === "function" ? (val) => Number.isInteger(val) : (val) => typeof val === "number" && Number.isFinite(val) && Math.floor(val) === val;
  function joinValues2(array2, separator = " | ") {
    return array2.map((val) => typeof val === "string" ? `'${val}'` : val).join(separator);
  }
  util2.joinValues = joinValues2;
  util2.jsonStringifyReplacer = (_, value) => {
    if (typeof value === "bigint") {
      return value.toString();
    }
    return value;
  };
})(util || (util = {}));
var objectUtil;
(function(objectUtil2) {
  objectUtil2.mergeShapes = (first, second) => {
    return {
      ...first,
      ...second
      // second overwrites first
    };
  };
})(objectUtil || (objectUtil = {}));
var ZodParsedType = util.arrayToEnum([
  "string",
  "nan",
  "number",
  "integer",
  "float",
  "boolean",
  "date",
  "bigint",
  "symbol",
  "function",
  "undefined",
  "null",
  "array",
  "object",
  "unknown",
  "promise",
  "void",
  "never",
  "map",
  "set"
]);
var getParsedType2 = (data) => {
  const t = typeof data;
  switch (t) {
    case "undefined":
      return ZodParsedType.undefined;
    case "string":
      return ZodParsedType.string;
    case "number":
      return Number.isNaN(data) ? ZodParsedType.nan : ZodParsedType.number;
    case "boolean":
      return ZodParsedType.boolean;
    case "function":
      return ZodParsedType.function;
    case "bigint":
      return ZodParsedType.bigint;
    case "symbol":
      return ZodParsedType.symbol;
    case "object":
      if (Array.isArray(data)) {
        return ZodParsedType.array;
      }
      if (data === null) {
        return ZodParsedType.null;
      }
      if (data.then && typeof data.then === "function" && data.catch && typeof data.catch === "function") {
        return ZodParsedType.promise;
      }
      if (typeof Map !== "undefined" && data instanceof Map) {
        return ZodParsedType.map;
      }
      if (typeof Set !== "undefined" && data instanceof Set) {
        return ZodParsedType.set;
      }
      if (typeof Date !== "undefined" && data instanceof Date) {
        return ZodParsedType.date;
      }
      return ZodParsedType.object;
    default:
      return ZodParsedType.unknown;
  }
};

// node_modules/zod/v3/ZodError.js
var ZodIssueCode = util.arrayToEnum([
  "invalid_type",
  "invalid_literal",
  "custom",
  "invalid_union",
  "invalid_union_discriminator",
  "invalid_enum_value",
  "unrecognized_keys",
  "invalid_arguments",
  "invalid_return_type",
  "invalid_date",
  "invalid_string",
  "too_small",
  "too_big",
  "invalid_intersection_types",
  "not_multiple_of",
  "not_finite"
]);
var quotelessJson = (obj) => {
  const json = JSON.stringify(obj, null, 2);
  return json.replace(/"([^"]+)":/g, "$1:");
};
var ZodError2 = class _ZodError extends Error {
  get errors() {
    return this.issues;
  }
  constructor(issues) {
    super();
    this.issues = [];
    this.addIssue = (sub) => {
      this.issues = [...this.issues, sub];
    };
    this.addIssues = (subs = []) => {
      this.issues = [...this.issues, ...subs];
    };
    const actualProto = new.target.prototype;
    if (Object.setPrototypeOf) {
      Object.setPrototypeOf(this, actualProto);
    } else {
      this.__proto__ = actualProto;
    }
    this.name = "ZodError";
    this.issues = issues;
  }
  format(_mapper) {
    const mapper = _mapper || function(issue2) {
      return issue2.message;
    };
    const fieldErrors = { _errors: [] };
    const processError = (error2) => {
      for (const issue2 of error2.issues) {
        if (issue2.code === "invalid_union") {
          issue2.unionErrors.map(processError);
        } else if (issue2.code === "invalid_return_type") {
          processError(issue2.returnTypeError);
        } else if (issue2.code === "invalid_arguments") {
          processError(issue2.argumentsError);
        } else if (issue2.path.length === 0) {
          fieldErrors._errors.push(mapper(issue2));
        } else {
          let curr = fieldErrors;
          let i = 0;
          while (i < issue2.path.length) {
            const el = issue2.path[i];
            const terminal = i === issue2.path.length - 1;
            if (!terminal) {
              curr[el] = curr[el] || { _errors: [] };
            } else {
              curr[el] = curr[el] || { _errors: [] };
              curr[el]._errors.push(mapper(issue2));
            }
            curr = curr[el];
            i++;
          }
        }
      }
    };
    processError(this);
    return fieldErrors;
  }
  static assert(value) {
    if (!(value instanceof _ZodError)) {
      throw new Error(`Not a ZodError: ${value}`);
    }
  }
  toString() {
    return this.message;
  }
  get message() {
    return JSON.stringify(this.issues, util.jsonStringifyReplacer, 2);
  }
  get isEmpty() {
    return this.issues.length === 0;
  }
  flatten(mapper = (issue2) => issue2.message) {
    const fieldErrors = {};
    const formErrors = [];
    for (const sub of this.issues) {
      if (sub.path.length > 0) {
        const firstEl = sub.path[0];
        fieldErrors[firstEl] = fieldErrors[firstEl] || [];
        fieldErrors[firstEl].push(mapper(sub));
      } else {
        formErrors.push(mapper(sub));
      }
    }
    return { formErrors, fieldErrors };
  }
  get formErrors() {
    return this.flatten();
  }
};
ZodError2.create = (issues) => {
  const error2 = new ZodError2(issues);
  return error2;
};

// node_modules/zod/v3/locales/en.js
var errorMap = (issue2, _ctx) => {
  let message;
  switch (issue2.code) {
    case ZodIssueCode.invalid_type:
      if (issue2.received === ZodParsedType.undefined) {
        message = "Required";
      } else {
        message = `Expected ${issue2.expected}, received ${issue2.received}`;
      }
      break;
    case ZodIssueCode.invalid_literal:
      message = `Invalid literal value, expected ${JSON.stringify(issue2.expected, util.jsonStringifyReplacer)}`;
      break;
    case ZodIssueCode.unrecognized_keys:
      message = `Unrecognized key(s) in object: ${util.joinValues(issue2.keys, ", ")}`;
      break;
    case ZodIssueCode.invalid_union:
      message = `Invalid input`;
      break;
    case ZodIssueCode.invalid_union_discriminator:
      message = `Invalid discriminator value. Expected ${util.joinValues(issue2.options)}`;
      break;
    case ZodIssueCode.invalid_enum_value:
      message = `Invalid enum value. Expected ${util.joinValues(issue2.options)}, received '${issue2.received}'`;
      break;
    case ZodIssueCode.invalid_arguments:
      message = `Invalid function arguments`;
      break;
    case ZodIssueCode.invalid_return_type:
      message = `Invalid function return type`;
      break;
    case ZodIssueCode.invalid_date:
      message = `Invalid date`;
      break;
    case ZodIssueCode.invalid_string:
      if (typeof issue2.validation === "object") {
        if ("includes" in issue2.validation) {
          message = `Invalid input: must include "${issue2.validation.includes}"`;
          if (typeof issue2.validation.position === "number") {
            message = `${message} at one or more positions greater than or equal to ${issue2.validation.position}`;
          }
        } else if ("startsWith" in issue2.validation) {
          message = `Invalid input: must start with "${issue2.validation.startsWith}"`;
        } else if ("endsWith" in issue2.validation) {
          message = `Invalid input: must end with "${issue2.validation.endsWith}"`;
        } else {
          util.assertNever(issue2.validation);
        }
      } else if (issue2.validation !== "regex") {
        message = `Invalid ${issue2.validation}`;
      } else {
        message = "Invalid";
      }
      break;
    case ZodIssueCode.too_small:
      if (issue2.type === "array")
        message = `Array must contain ${issue2.exact ? "exactly" : issue2.inclusive ? `at least` : `more than`} ${issue2.minimum} element(s)`;
      else if (issue2.type === "string")
        message = `String must contain ${issue2.exact ? "exactly" : issue2.inclusive ? `at least` : `over`} ${issue2.minimum} character(s)`;
      else if (issue2.type === "number")
        message = `Number must be ${issue2.exact ? `exactly equal to ` : issue2.inclusive ? `greater than or equal to ` : `greater than `}${issue2.minimum}`;
      else if (issue2.type === "bigint")
        message = `Number must be ${issue2.exact ? `exactly equal to ` : issue2.inclusive ? `greater than or equal to ` : `greater than `}${issue2.minimum}`;
      else if (issue2.type === "date")
        message = `Date must be ${issue2.exact ? `exactly equal to ` : issue2.inclusive ? `greater than or equal to ` : `greater than `}${new Date(Number(issue2.minimum))}`;
      else
        message = "Invalid input";
      break;
    case ZodIssueCode.too_big:
      if (issue2.type === "array")
        message = `Array must contain ${issue2.exact ? `exactly` : issue2.inclusive ? `at most` : `less than`} ${issue2.maximum} element(s)`;
      else if (issue2.type === "string")
        message = `String must contain ${issue2.exact ? `exactly` : issue2.inclusive ? `at most` : `under`} ${issue2.maximum} character(s)`;
      else if (issue2.type === "number")
        message = `Number must be ${issue2.exact ? `exactly` : issue2.inclusive ? `less than or equal to` : `less than`} ${issue2.maximum}`;
      else if (issue2.type === "bigint")
        message = `BigInt must be ${issue2.exact ? `exactly` : issue2.inclusive ? `less than or equal to` : `less than`} ${issue2.maximum}`;
      else if (issue2.type === "date")
        message = `Date must be ${issue2.exact ? `exactly` : issue2.inclusive ? `smaller than or equal to` : `smaller than`} ${new Date(Number(issue2.maximum))}`;
      else
        message = "Invalid input";
      break;
    case ZodIssueCode.custom:
      message = `Invalid input`;
      break;
    case ZodIssueCode.invalid_intersection_types:
      message = `Intersection results could not be merged`;
      break;
    case ZodIssueCode.not_multiple_of:
      message = `Number must be a multiple of ${issue2.multipleOf}`;
      break;
    case ZodIssueCode.not_finite:
      message = "Number must be finite";
      break;
    default:
      message = _ctx.defaultError;
      util.assertNever(issue2);
  }
  return { message };
};
var en_default2 = errorMap;

// node_modules/zod/v3/errors.js
var overrideErrorMap = en_default2;
function setErrorMap(map) {
  overrideErrorMap = map;
}
function getErrorMap() {
  return overrideErrorMap;
}

// node_modules/zod/v3/helpers/parseUtil.js
var makeIssue = (params) => {
  const { data, path, errorMaps, issueData } = params;
  const fullPath = [...path, ...issueData.path || []];
  const fullIssue = {
    ...issueData,
    path: fullPath
  };
  if (issueData.message !== void 0) {
    return {
      ...issueData,
      path: fullPath,
      message: issueData.message
    };
  }
  let errorMessage2 = "";
  const maps = errorMaps.filter((m) => !!m).slice().reverse();
  for (const map of maps) {
    errorMessage2 = map(fullIssue, { data, defaultError: errorMessage2 }).message;
  }
  return {
    ...issueData,
    path: fullPath,
    message: errorMessage2
  };
};
var EMPTY_PATH = [];
function addIssueToContext(ctx, issueData) {
  const overrideMap = getErrorMap();
  const issue2 = makeIssue({
    issueData,
    data: ctx.data,
    path: ctx.path,
    errorMaps: [
      ctx.common.contextualErrorMap,
      // contextual error map is first priority
      ctx.schemaErrorMap,
      // then schema-bound map if available
      overrideMap,
      // then global override map
      overrideMap === en_default2 ? void 0 : en_default2
      // then global default map
    ].filter((x) => !!x)
  });
  ctx.common.issues.push(issue2);
}
var ParseStatus = class _ParseStatus {
  constructor() {
    this.value = "valid";
  }
  dirty() {
    if (this.value === "valid")
      this.value = "dirty";
  }
  abort() {
    if (this.value !== "aborted")
      this.value = "aborted";
  }
  static mergeArray(status, results) {
    const arrayValue = [];
    for (const s of results) {
      if (s.status === "aborted")
        return INVALID;
      if (s.status === "dirty")
        status.dirty();
      arrayValue.push(s.value);
    }
    return { status: status.value, value: arrayValue };
  }
  static async mergeObjectAsync(status, pairs) {
    const syncPairs = [];
    for (const pair of pairs) {
      const key = await pair.key;
      const value = await pair.value;
      syncPairs.push({
        key,
        value
      });
    }
    return _ParseStatus.mergeObjectSync(status, syncPairs);
  }
  static mergeObjectSync(status, pairs) {
    const finalObject = {};
    for (const pair of pairs) {
      const { key, value } = pair;
      if (key.status === "aborted")
        return INVALID;
      if (value.status === "aborted")
        return INVALID;
      if (key.status === "dirty")
        status.dirty();
      if (value.status === "dirty")
        status.dirty();
      if (key.value !== "__proto__" && (typeof value.value !== "undefined" || pair.alwaysSet)) {
        finalObject[key.value] = value.value;
      }
    }
    return { status: status.value, value: finalObject };
  }
};
var INVALID = Object.freeze({
  status: "aborted"
});
var DIRTY = (value) => ({ status: "dirty", value });
var OK = (value) => ({ status: "valid", value });
var isAborted = (x) => x.status === "aborted";
var isDirty = (x) => x.status === "dirty";
var isValid = (x) => x.status === "valid";
var isAsync = (x) => typeof Promise !== "undefined" && x instanceof Promise;

// node_modules/zod/v3/helpers/errorUtil.js
var errorUtil;
(function(errorUtil2) {
  errorUtil2.errToObj = (message) => typeof message === "string" ? { message } : message || {};
  errorUtil2.toString = (message) => typeof message === "string" ? message : message?.message;
})(errorUtil || (errorUtil = {}));

// node_modules/zod/v3/types.js
var ParseInputLazyPath = class {
  constructor(parent, value, path, key) {
    this._cachedPath = [];
    this.parent = parent;
    this.data = value;
    this._path = path;
    this._key = key;
  }
  get path() {
    if (!this._cachedPath.length) {
      if (Array.isArray(this._key)) {
        this._cachedPath.push(...this._path, ...this._key);
      } else {
        this._cachedPath.push(...this._path, this._key);
      }
    }
    return this._cachedPath;
  }
};
var handleResult = (ctx, result) => {
  if (isValid(result)) {
    return { success: true, data: result.value };
  } else {
    if (!ctx.common.issues.length) {
      throw new Error("Validation failed but no issues detected.");
    }
    return {
      success: false,
      get error() {
        if (this._error)
          return this._error;
        const error2 = new ZodError2(ctx.common.issues);
        this._error = error2;
        return this._error;
      }
    };
  }
};
function processCreateParams(params) {
  if (!params)
    return {};
  const { errorMap: errorMap2, invalid_type_error, required_error, description } = params;
  if (errorMap2 && (invalid_type_error || required_error)) {
    throw new Error(`Can't use "invalid_type_error" or "required_error" in conjunction with custom error map.`);
  }
  if (errorMap2)
    return { errorMap: errorMap2, description };
  const customMap = (iss, ctx) => {
    const { message } = params;
    if (iss.code === "invalid_enum_value") {
      return { message: message ?? ctx.defaultError };
    }
    if (typeof ctx.data === "undefined") {
      return { message: message ?? required_error ?? ctx.defaultError };
    }
    if (iss.code !== "invalid_type")
      return { message: ctx.defaultError };
    return { message: message ?? invalid_type_error ?? ctx.defaultError };
  };
  return { errorMap: customMap, description };
}
var ZodType2 = class {
  get description() {
    return this._def.description;
  }
  _getType(input2) {
    return getParsedType2(input2.data);
  }
  _getOrReturnCtx(input2, ctx) {
    return ctx || {
      common: input2.parent.common,
      data: input2.data,
      parsedType: getParsedType2(input2.data),
      schemaErrorMap: this._def.errorMap,
      path: input2.path,
      parent: input2.parent
    };
  }
  _processInputParams(input2) {
    return {
      status: new ParseStatus(),
      ctx: {
        common: input2.parent.common,
        data: input2.data,
        parsedType: getParsedType2(input2.data),
        schemaErrorMap: this._def.errorMap,
        path: input2.path,
        parent: input2.parent
      }
    };
  }
  _parseSync(input2) {
    const result = this._parse(input2);
    if (isAsync(result)) {
      throw new Error("Synchronous parse encountered promise.");
    }
    return result;
  }
  _parseAsync(input2) {
    const result = this._parse(input2);
    return Promise.resolve(result);
  }
  parse(data, params) {
    const result = this.safeParse(data, params);
    if (result.success)
      return result.data;
    throw result.error;
  }
  safeParse(data, params) {
    const ctx = {
      common: {
        issues: [],
        async: params?.async ?? false,
        contextualErrorMap: params?.errorMap
      },
      path: params?.path || [],
      schemaErrorMap: this._def.errorMap,
      parent: null,
      data,
      parsedType: getParsedType2(data)
    };
    const result = this._parseSync({ data, path: ctx.path, parent: ctx });
    return handleResult(ctx, result);
  }
  "~validate"(data) {
    const ctx = {
      common: {
        issues: [],
        async: !!this["~standard"].async
      },
      path: [],
      schemaErrorMap: this._def.errorMap,
      parent: null,
      data,
      parsedType: getParsedType2(data)
    };
    if (!this["~standard"].async) {
      try {
        const result = this._parseSync({ data, path: [], parent: ctx });
        return isValid(result) ? {
          value: result.value
        } : {
          issues: ctx.common.issues
        };
      } catch (err) {
        if (err?.message?.toLowerCase()?.includes("encountered")) {
          this["~standard"].async = true;
        }
        ctx.common = {
          issues: [],
          async: true
        };
      }
    }
    return this._parseAsync({ data, path: [], parent: ctx }).then((result) => isValid(result) ? {
      value: result.value
    } : {
      issues: ctx.common.issues
    });
  }
  async parseAsync(data, params) {
    const result = await this.safeParseAsync(data, params);
    if (result.success)
      return result.data;
    throw result.error;
  }
  async safeParseAsync(data, params) {
    const ctx = {
      common: {
        issues: [],
        contextualErrorMap: params?.errorMap,
        async: true
      },
      path: params?.path || [],
      schemaErrorMap: this._def.errorMap,
      parent: null,
      data,
      parsedType: getParsedType2(data)
    };
    const maybeAsyncResult = this._parse({ data, path: ctx.path, parent: ctx });
    const result = await (isAsync(maybeAsyncResult) ? maybeAsyncResult : Promise.resolve(maybeAsyncResult));
    return handleResult(ctx, result);
  }
  refine(check2, message) {
    const getIssueProperties = (val) => {
      if (typeof message === "string" || typeof message === "undefined") {
        return { message };
      } else if (typeof message === "function") {
        return message(val);
      } else {
        return message;
      }
    };
    return this._refinement((val, ctx) => {
      const result = check2(val);
      const setError = () => ctx.addIssue({
        code: ZodIssueCode.custom,
        ...getIssueProperties(val)
      });
      if (typeof Promise !== "undefined" && result instanceof Promise) {
        return result.then((data) => {
          if (!data) {
            setError();
            return false;
          } else {
            return true;
          }
        });
      }
      if (!result) {
        setError();
        return false;
      } else {
        return true;
      }
    });
  }
  refinement(check2, refinementData) {
    return this._refinement((val, ctx) => {
      if (!check2(val)) {
        ctx.addIssue(typeof refinementData === "function" ? refinementData(val, ctx) : refinementData);
        return false;
      } else {
        return true;
      }
    });
  }
  _refinement(refinement) {
    return new ZodEffects({
      schema: this,
      typeName: ZodFirstPartyTypeKind.ZodEffects,
      effect: { type: "refinement", refinement }
    });
  }
  superRefine(refinement) {
    return this._refinement(refinement);
  }
  constructor(def) {
    this.spa = this.safeParseAsync;
    this._def = def;
    this.parse = this.parse.bind(this);
    this.safeParse = this.safeParse.bind(this);
    this.parseAsync = this.parseAsync.bind(this);
    this.safeParseAsync = this.safeParseAsync.bind(this);
    this.spa = this.spa.bind(this);
    this.refine = this.refine.bind(this);
    this.refinement = this.refinement.bind(this);
    this.superRefine = this.superRefine.bind(this);
    this.optional = this.optional.bind(this);
    this.nullable = this.nullable.bind(this);
    this.nullish = this.nullish.bind(this);
    this.array = this.array.bind(this);
    this.promise = this.promise.bind(this);
    this.or = this.or.bind(this);
    this.and = this.and.bind(this);
    this.transform = this.transform.bind(this);
    this.brand = this.brand.bind(this);
    this.default = this.default.bind(this);
    this.catch = this.catch.bind(this);
    this.describe = this.describe.bind(this);
    this.pipe = this.pipe.bind(this);
    this.readonly = this.readonly.bind(this);
    this.isNullable = this.isNullable.bind(this);
    this.isOptional = this.isOptional.bind(this);
    this["~standard"] = {
      version: 1,
      vendor: "zod",
      validate: (data) => this["~validate"](data)
    };
  }
  optional() {
    return ZodOptional2.create(this, this._def);
  }
  nullable() {
    return ZodNullable2.create(this, this._def);
  }
  nullish() {
    return this.nullable().optional();
  }
  array() {
    return ZodArray2.create(this);
  }
  promise() {
    return ZodPromise.create(this, this._def);
  }
  or(option) {
    return ZodUnion2.create([this, option], this._def);
  }
  and(incoming) {
    return ZodIntersection2.create(this, incoming, this._def);
  }
  transform(transform2) {
    return new ZodEffects({
      ...processCreateParams(this._def),
      schema: this,
      typeName: ZodFirstPartyTypeKind.ZodEffects,
      effect: { type: "transform", transform: transform2 }
    });
  }
  default(def) {
    const defaultValueFunc = typeof def === "function" ? def : () => def;
    return new ZodDefault2({
      ...processCreateParams(this._def),
      innerType: this,
      defaultValue: defaultValueFunc,
      typeName: ZodFirstPartyTypeKind.ZodDefault
    });
  }
  brand() {
    return new ZodBranded({
      typeName: ZodFirstPartyTypeKind.ZodBranded,
      type: this,
      ...processCreateParams(this._def)
    });
  }
  catch(def) {
    const catchValueFunc = typeof def === "function" ? def : () => def;
    return new ZodCatch2({
      ...processCreateParams(this._def),
      innerType: this,
      catchValue: catchValueFunc,
      typeName: ZodFirstPartyTypeKind.ZodCatch
    });
  }
  describe(description) {
    const This = this.constructor;
    return new This({
      ...this._def,
      description
    });
  }
  pipe(target) {
    return ZodPipeline.create(this, target);
  }
  readonly() {
    return ZodReadonly2.create(this);
  }
  isOptional() {
    return this.safeParse(void 0).success;
  }
  isNullable() {
    return this.safeParse(null).success;
  }
};
var cuidRegex = /^c[^\s-]{8,}$/i;
var cuid2Regex = /^[0-9a-z]+$/;
var ulidRegex = /^[0-9A-HJKMNP-TV-Z]{26}$/i;
var uuidRegex = /^[0-9a-fA-F]{8}\b-[0-9a-fA-F]{4}\b-[0-9a-fA-F]{4}\b-[0-9a-fA-F]{4}\b-[0-9a-fA-F]{12}$/i;
var nanoidRegex = /^[a-z0-9_-]{21}$/i;
var jwtRegex = /^[A-Za-z0-9-_]+\.[A-Za-z0-9-_]+\.[A-Za-z0-9-_]*$/;
var durationRegex = /^[-+]?P(?!$)(?:(?:[-+]?\d+Y)|(?:[-+]?\d+[.,]\d+Y$))?(?:(?:[-+]?\d+M)|(?:[-+]?\d+[.,]\d+M$))?(?:(?:[-+]?\d+W)|(?:[-+]?\d+[.,]\d+W$))?(?:(?:[-+]?\d+D)|(?:[-+]?\d+[.,]\d+D$))?(?:T(?=[\d+-])(?:(?:[-+]?\d+H)|(?:[-+]?\d+[.,]\d+H$))?(?:(?:[-+]?\d+M)|(?:[-+]?\d+[.,]\d+M$))?(?:[-+]?\d+(?:[.,]\d+)?S)?)??$/;
var emailRegex = /^(?!\.)(?!.*\.\.)([A-Z0-9_'+\-\.]*)[A-Z0-9_+-]@([A-Z0-9][A-Z0-9\-]*\.)+[A-Z]{2,}$/i;
var _emojiRegex = `^(\\p{Extended_Pictographic}|\\p{Emoji_Component})+$`;
var emojiRegex;
var ipv4Regex = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;
var ipv4CidrRegex = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\/(3[0-2]|[12]?[0-9])$/;
var ipv6Regex = /^(([0-9a-fA-F]{1,4}:){7,7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:)|fe80:(:[0-9a-fA-F]{0,4}){0,4}%[0-9a-zA-Z]{1,}|::(ffff(:0{1,4}){0,1}:){0,1}((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])|([0-9a-fA-F]{1,4}:){1,4}:((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9]))$/;
var ipv6CidrRegex = /^(([0-9a-fA-F]{1,4}:){7,7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:)|fe80:(:[0-9a-fA-F]{0,4}){0,4}%[0-9a-zA-Z]{1,}|::(ffff(:0{1,4}){0,1}:){0,1}((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])|([0-9a-fA-F]{1,4}:){1,4}:((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9]))\/(12[0-8]|1[01][0-9]|[1-9]?[0-9])$/;
var base64Regex = /^([0-9a-zA-Z+/]{4})*(([0-9a-zA-Z+/]{2}==)|([0-9a-zA-Z+/]{3}=))?$/;
var base64urlRegex = /^([0-9a-zA-Z-_]{4})*(([0-9a-zA-Z-_]{2}(==)?)|([0-9a-zA-Z-_]{3}(=)?))?$/;
var dateRegexSource = `((\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-((0[13578]|1[02])-(0[1-9]|[12]\\d|3[01])|(0[469]|11)-(0[1-9]|[12]\\d|30)|(02)-(0[1-9]|1\\d|2[0-8])))`;
var dateRegex = new RegExp(`^${dateRegexSource}$`);
function timeRegexSource(args) {
  let secondsRegexSource = `[0-5]\\d`;
  if (args.precision) {
    secondsRegexSource = `${secondsRegexSource}\\.\\d{${args.precision}}`;
  } else if (args.precision == null) {
    secondsRegexSource = `${secondsRegexSource}(\\.\\d+)?`;
  }
  const secondsQuantifier = args.precision ? "+" : "?";
  return `([01]\\d|2[0-3]):[0-5]\\d(:${secondsRegexSource})${secondsQuantifier}`;
}
function timeRegex(args) {
  return new RegExp(`^${timeRegexSource(args)}$`);
}
function datetimeRegex(args) {
  let regex = `${dateRegexSource}T${timeRegexSource(args)}`;
  const opts = [];
  opts.push(args.local ? `Z?` : `Z`);
  if (args.offset)
    opts.push(`([+-]\\d{2}:?\\d{2})`);
  regex = `${regex}(${opts.join("|")})`;
  return new RegExp(`^${regex}$`);
}
function isValidIP(ip, version2) {
  if ((version2 === "v4" || !version2) && ipv4Regex.test(ip)) {
    return true;
  }
  if ((version2 === "v6" || !version2) && ipv6Regex.test(ip)) {
    return true;
  }
  return false;
}
function isValidJWT2(jwt, alg) {
  if (!jwtRegex.test(jwt))
    return false;
  try {
    const [header] = jwt.split(".");
    if (!header)
      return false;
    const base642 = header.replace(/-/g, "+").replace(/_/g, "/").padEnd(header.length + (4 - header.length % 4) % 4, "=");
    const decoded = JSON.parse(atob(base642));
    if (typeof decoded !== "object" || decoded === null)
      return false;
    if ("typ" in decoded && decoded?.typ !== "JWT")
      return false;
    if (!decoded.alg)
      return false;
    if (alg && decoded.alg !== alg)
      return false;
    return true;
  } catch {
    return false;
  }
}
function isValidCidr(ip, version2) {
  if ((version2 === "v4" || !version2) && ipv4CidrRegex.test(ip)) {
    return true;
  }
  if ((version2 === "v6" || !version2) && ipv6CidrRegex.test(ip)) {
    return true;
  }
  return false;
}
var ZodString2 = class _ZodString2 extends ZodType2 {
  _parse(input2) {
    if (this._def.coerce) {
      input2.data = String(input2.data);
    }
    const parsedType2 = this._getType(input2);
    if (parsedType2 !== ZodParsedType.string) {
      const ctx2 = this._getOrReturnCtx(input2);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.string,
        received: ctx2.parsedType
      });
      return INVALID;
    }
    const status = new ParseStatus();
    let ctx = void 0;
    for (const check2 of this._def.checks) {
      if (check2.kind === "min") {
        if (input2.data.length < check2.value) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_small,
            minimum: check2.value,
            type: "string",
            inclusive: true,
            exact: false,
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "max") {
        if (input2.data.length > check2.value) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_big,
            maximum: check2.value,
            type: "string",
            inclusive: true,
            exact: false,
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "length") {
        const tooBig = input2.data.length > check2.value;
        const tooSmall = input2.data.length < check2.value;
        if (tooBig || tooSmall) {
          ctx = this._getOrReturnCtx(input2, ctx);
          if (tooBig) {
            addIssueToContext(ctx, {
              code: ZodIssueCode.too_big,
              maximum: check2.value,
              type: "string",
              inclusive: true,
              exact: true,
              message: check2.message
            });
          } else if (tooSmall) {
            addIssueToContext(ctx, {
              code: ZodIssueCode.too_small,
              minimum: check2.value,
              type: "string",
              inclusive: true,
              exact: true,
              message: check2.message
            });
          }
          status.dirty();
        }
      } else if (check2.kind === "email") {
        if (!emailRegex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "email",
            code: ZodIssueCode.invalid_string,
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "emoji") {
        if (!emojiRegex) {
          emojiRegex = new RegExp(_emojiRegex, "u");
        }
        if (!emojiRegex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "emoji",
            code: ZodIssueCode.invalid_string,
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "uuid") {
        if (!uuidRegex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "uuid",
            code: ZodIssueCode.invalid_string,
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "nanoid") {
        if (!nanoidRegex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "nanoid",
            code: ZodIssueCode.invalid_string,
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "cuid") {
        if (!cuidRegex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "cuid",
            code: ZodIssueCode.invalid_string,
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "cuid2") {
        if (!cuid2Regex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "cuid2",
            code: ZodIssueCode.invalid_string,
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "ulid") {
        if (!ulidRegex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "ulid",
            code: ZodIssueCode.invalid_string,
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "url") {
        try {
          new URL(input2.data);
        } catch {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "url",
            code: ZodIssueCode.invalid_string,
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "regex") {
        check2.regex.lastIndex = 0;
        const testResult = check2.regex.test(input2.data);
        if (!testResult) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "regex",
            code: ZodIssueCode.invalid_string,
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "trim") {
        input2.data = input2.data.trim();
      } else if (check2.kind === "includes") {
        if (!input2.data.includes(check2.value, check2.position)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: { includes: check2.value, position: check2.position },
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "toLowerCase") {
        input2.data = input2.data.toLowerCase();
      } else if (check2.kind === "toUpperCase") {
        input2.data = input2.data.toUpperCase();
      } else if (check2.kind === "startsWith") {
        if (!input2.data.startsWith(check2.value)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: { startsWith: check2.value },
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "endsWith") {
        if (!input2.data.endsWith(check2.value)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: { endsWith: check2.value },
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "datetime") {
        const regex = datetimeRegex(check2);
        if (!regex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: "datetime",
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "date") {
        const regex = dateRegex;
        if (!regex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: "date",
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "time") {
        const regex = timeRegex(check2);
        if (!regex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: "time",
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "duration") {
        if (!durationRegex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "duration",
            code: ZodIssueCode.invalid_string,
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "ip") {
        if (!isValidIP(input2.data, check2.version)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "ip",
            code: ZodIssueCode.invalid_string,
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "jwt") {
        if (!isValidJWT2(input2.data, check2.alg)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "jwt",
            code: ZodIssueCode.invalid_string,
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "cidr") {
        if (!isValidCidr(input2.data, check2.version)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "cidr",
            code: ZodIssueCode.invalid_string,
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "base64") {
        if (!base64Regex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "base64",
            code: ZodIssueCode.invalid_string,
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "base64url") {
        if (!base64urlRegex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "base64url",
            code: ZodIssueCode.invalid_string,
            message: check2.message
          });
          status.dirty();
        }
      } else {
        util.assertNever(check2);
      }
    }
    return { status: status.value, value: input2.data };
  }
  _regex(regex, validation, message) {
    return this.refinement((data) => regex.test(data), {
      validation,
      code: ZodIssueCode.invalid_string,
      ...errorUtil.errToObj(message)
    });
  }
  _addCheck(check2) {
    return new _ZodString2({
      ...this._def,
      checks: [...this._def.checks, check2]
    });
  }
  email(message) {
    return this._addCheck({ kind: "email", ...errorUtil.errToObj(message) });
  }
  url(message) {
    return this._addCheck({ kind: "url", ...errorUtil.errToObj(message) });
  }
  emoji(message) {
    return this._addCheck({ kind: "emoji", ...errorUtil.errToObj(message) });
  }
  uuid(message) {
    return this._addCheck({ kind: "uuid", ...errorUtil.errToObj(message) });
  }
  nanoid(message) {
    return this._addCheck({ kind: "nanoid", ...errorUtil.errToObj(message) });
  }
  cuid(message) {
    return this._addCheck({ kind: "cuid", ...errorUtil.errToObj(message) });
  }
  cuid2(message) {
    return this._addCheck({ kind: "cuid2", ...errorUtil.errToObj(message) });
  }
  ulid(message) {
    return this._addCheck({ kind: "ulid", ...errorUtil.errToObj(message) });
  }
  base64(message) {
    return this._addCheck({ kind: "base64", ...errorUtil.errToObj(message) });
  }
  base64url(message) {
    return this._addCheck({
      kind: "base64url",
      ...errorUtil.errToObj(message)
    });
  }
  jwt(options) {
    return this._addCheck({ kind: "jwt", ...errorUtil.errToObj(options) });
  }
  ip(options) {
    return this._addCheck({ kind: "ip", ...errorUtil.errToObj(options) });
  }
  cidr(options) {
    return this._addCheck({ kind: "cidr", ...errorUtil.errToObj(options) });
  }
  datetime(options) {
    if (typeof options === "string") {
      return this._addCheck({
        kind: "datetime",
        precision: null,
        offset: false,
        local: false,
        message: options
      });
    }
    return this._addCheck({
      kind: "datetime",
      precision: typeof options?.precision === "undefined" ? null : options?.precision,
      offset: options?.offset ?? false,
      local: options?.local ?? false,
      ...errorUtil.errToObj(options?.message)
    });
  }
  date(message) {
    return this._addCheck({ kind: "date", message });
  }
  time(options) {
    if (typeof options === "string") {
      return this._addCheck({
        kind: "time",
        precision: null,
        message: options
      });
    }
    return this._addCheck({
      kind: "time",
      precision: typeof options?.precision === "undefined" ? null : options?.precision,
      ...errorUtil.errToObj(options?.message)
    });
  }
  duration(message) {
    return this._addCheck({ kind: "duration", ...errorUtil.errToObj(message) });
  }
  regex(regex, message) {
    return this._addCheck({
      kind: "regex",
      regex,
      ...errorUtil.errToObj(message)
    });
  }
  includes(value, options) {
    return this._addCheck({
      kind: "includes",
      value,
      position: options?.position,
      ...errorUtil.errToObj(options?.message)
    });
  }
  startsWith(value, message) {
    return this._addCheck({
      kind: "startsWith",
      value,
      ...errorUtil.errToObj(message)
    });
  }
  endsWith(value, message) {
    return this._addCheck({
      kind: "endsWith",
      value,
      ...errorUtil.errToObj(message)
    });
  }
  min(minLength, message) {
    return this._addCheck({
      kind: "min",
      value: minLength,
      ...errorUtil.errToObj(message)
    });
  }
  max(maxLength, message) {
    return this._addCheck({
      kind: "max",
      value: maxLength,
      ...errorUtil.errToObj(message)
    });
  }
  length(len, message) {
    return this._addCheck({
      kind: "length",
      value: len,
      ...errorUtil.errToObj(message)
    });
  }
  /**
   * Equivalent to `.min(1)`
   */
  nonempty(message) {
    return this.min(1, errorUtil.errToObj(message));
  }
  trim() {
    return new _ZodString2({
      ...this._def,
      checks: [...this._def.checks, { kind: "trim" }]
    });
  }
  toLowerCase() {
    return new _ZodString2({
      ...this._def,
      checks: [...this._def.checks, { kind: "toLowerCase" }]
    });
  }
  toUpperCase() {
    return new _ZodString2({
      ...this._def,
      checks: [...this._def.checks, { kind: "toUpperCase" }]
    });
  }
  get isDatetime() {
    return !!this._def.checks.find((ch) => ch.kind === "datetime");
  }
  get isDate() {
    return !!this._def.checks.find((ch) => ch.kind === "date");
  }
  get isTime() {
    return !!this._def.checks.find((ch) => ch.kind === "time");
  }
  get isDuration() {
    return !!this._def.checks.find((ch) => ch.kind === "duration");
  }
  get isEmail() {
    return !!this._def.checks.find((ch) => ch.kind === "email");
  }
  get isURL() {
    return !!this._def.checks.find((ch) => ch.kind === "url");
  }
  get isEmoji() {
    return !!this._def.checks.find((ch) => ch.kind === "emoji");
  }
  get isUUID() {
    return !!this._def.checks.find((ch) => ch.kind === "uuid");
  }
  get isNANOID() {
    return !!this._def.checks.find((ch) => ch.kind === "nanoid");
  }
  get isCUID() {
    return !!this._def.checks.find((ch) => ch.kind === "cuid");
  }
  get isCUID2() {
    return !!this._def.checks.find((ch) => ch.kind === "cuid2");
  }
  get isULID() {
    return !!this._def.checks.find((ch) => ch.kind === "ulid");
  }
  get isIP() {
    return !!this._def.checks.find((ch) => ch.kind === "ip");
  }
  get isCIDR() {
    return !!this._def.checks.find((ch) => ch.kind === "cidr");
  }
  get isBase64() {
    return !!this._def.checks.find((ch) => ch.kind === "base64");
  }
  get isBase64url() {
    return !!this._def.checks.find((ch) => ch.kind === "base64url");
  }
  get minLength() {
    let min = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "min") {
        if (min === null || ch.value > min)
          min = ch.value;
      }
    }
    return min;
  }
  get maxLength() {
    let max = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "max") {
        if (max === null || ch.value < max)
          max = ch.value;
      }
    }
    return max;
  }
};
ZodString2.create = (params) => {
  return new ZodString2({
    checks: [],
    typeName: ZodFirstPartyTypeKind.ZodString,
    coerce: params?.coerce ?? false,
    ...processCreateParams(params)
  });
};
function floatSafeRemainder2(val, step) {
  const valDecCount = (val.toString().split(".")[1] || "").length;
  const stepDecCount = (step.toString().split(".")[1] || "").length;
  const decCount = valDecCount > stepDecCount ? valDecCount : stepDecCount;
  const valInt = Number.parseInt(val.toFixed(decCount).replace(".", ""));
  const stepInt = Number.parseInt(step.toFixed(decCount).replace(".", ""));
  return valInt % stepInt / 10 ** decCount;
}
var ZodNumber2 = class _ZodNumber extends ZodType2 {
  constructor() {
    super(...arguments);
    this.min = this.gte;
    this.max = this.lte;
    this.step = this.multipleOf;
  }
  _parse(input2) {
    if (this._def.coerce) {
      input2.data = Number(input2.data);
    }
    const parsedType2 = this._getType(input2);
    if (parsedType2 !== ZodParsedType.number) {
      const ctx2 = this._getOrReturnCtx(input2);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.number,
        received: ctx2.parsedType
      });
      return INVALID;
    }
    let ctx = void 0;
    const status = new ParseStatus();
    for (const check2 of this._def.checks) {
      if (check2.kind === "int") {
        if (!util.isInteger(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_type,
            expected: "integer",
            received: "float",
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "min") {
        const tooSmall = check2.inclusive ? input2.data < check2.value : input2.data <= check2.value;
        if (tooSmall) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_small,
            minimum: check2.value,
            type: "number",
            inclusive: check2.inclusive,
            exact: false,
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "max") {
        const tooBig = check2.inclusive ? input2.data > check2.value : input2.data >= check2.value;
        if (tooBig) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_big,
            maximum: check2.value,
            type: "number",
            inclusive: check2.inclusive,
            exact: false,
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "multipleOf") {
        if (floatSafeRemainder2(input2.data, check2.value) !== 0) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.not_multiple_of,
            multipleOf: check2.value,
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "finite") {
        if (!Number.isFinite(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.not_finite,
            message: check2.message
          });
          status.dirty();
        }
      } else {
        util.assertNever(check2);
      }
    }
    return { status: status.value, value: input2.data };
  }
  gte(value, message) {
    return this.setLimit("min", value, true, errorUtil.toString(message));
  }
  gt(value, message) {
    return this.setLimit("min", value, false, errorUtil.toString(message));
  }
  lte(value, message) {
    return this.setLimit("max", value, true, errorUtil.toString(message));
  }
  lt(value, message) {
    return this.setLimit("max", value, false, errorUtil.toString(message));
  }
  setLimit(kind, value, inclusive, message) {
    return new _ZodNumber({
      ...this._def,
      checks: [
        ...this._def.checks,
        {
          kind,
          value,
          inclusive,
          message: errorUtil.toString(message)
        }
      ]
    });
  }
  _addCheck(check2) {
    return new _ZodNumber({
      ...this._def,
      checks: [...this._def.checks, check2]
    });
  }
  int(message) {
    return this._addCheck({
      kind: "int",
      message: errorUtil.toString(message)
    });
  }
  positive(message) {
    return this._addCheck({
      kind: "min",
      value: 0,
      inclusive: false,
      message: errorUtil.toString(message)
    });
  }
  negative(message) {
    return this._addCheck({
      kind: "max",
      value: 0,
      inclusive: false,
      message: errorUtil.toString(message)
    });
  }
  nonpositive(message) {
    return this._addCheck({
      kind: "max",
      value: 0,
      inclusive: true,
      message: errorUtil.toString(message)
    });
  }
  nonnegative(message) {
    return this._addCheck({
      kind: "min",
      value: 0,
      inclusive: true,
      message: errorUtil.toString(message)
    });
  }
  multipleOf(value, message) {
    return this._addCheck({
      kind: "multipleOf",
      value,
      message: errorUtil.toString(message)
    });
  }
  finite(message) {
    return this._addCheck({
      kind: "finite",
      message: errorUtil.toString(message)
    });
  }
  safe(message) {
    return this._addCheck({
      kind: "min",
      inclusive: true,
      value: Number.MIN_SAFE_INTEGER,
      message: errorUtil.toString(message)
    })._addCheck({
      kind: "max",
      inclusive: true,
      value: Number.MAX_SAFE_INTEGER,
      message: errorUtil.toString(message)
    });
  }
  get minValue() {
    let min = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "min") {
        if (min === null || ch.value > min)
          min = ch.value;
      }
    }
    return min;
  }
  get maxValue() {
    let max = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "max") {
        if (max === null || ch.value < max)
          max = ch.value;
      }
    }
    return max;
  }
  get isInt() {
    return !!this._def.checks.find((ch) => ch.kind === "int" || ch.kind === "multipleOf" && util.isInteger(ch.value));
  }
  get isFinite() {
    let max = null;
    let min = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "finite" || ch.kind === "int" || ch.kind === "multipleOf") {
        return true;
      } else if (ch.kind === "min") {
        if (min === null || ch.value > min)
          min = ch.value;
      } else if (ch.kind === "max") {
        if (max === null || ch.value < max)
          max = ch.value;
      }
    }
    return Number.isFinite(min) && Number.isFinite(max);
  }
};
ZodNumber2.create = (params) => {
  return new ZodNumber2({
    checks: [],
    typeName: ZodFirstPartyTypeKind.ZodNumber,
    coerce: params?.coerce || false,
    ...processCreateParams(params)
  });
};
var ZodBigInt = class _ZodBigInt extends ZodType2 {
  constructor() {
    super(...arguments);
    this.min = this.gte;
    this.max = this.lte;
  }
  _parse(input2) {
    if (this._def.coerce) {
      try {
        input2.data = BigInt(input2.data);
      } catch {
        return this._getInvalidInput(input2);
      }
    }
    const parsedType2 = this._getType(input2);
    if (parsedType2 !== ZodParsedType.bigint) {
      return this._getInvalidInput(input2);
    }
    let ctx = void 0;
    const status = new ParseStatus();
    for (const check2 of this._def.checks) {
      if (check2.kind === "min") {
        const tooSmall = check2.inclusive ? input2.data < check2.value : input2.data <= check2.value;
        if (tooSmall) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_small,
            type: "bigint",
            minimum: check2.value,
            inclusive: check2.inclusive,
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "max") {
        const tooBig = check2.inclusive ? input2.data > check2.value : input2.data >= check2.value;
        if (tooBig) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_big,
            type: "bigint",
            maximum: check2.value,
            inclusive: check2.inclusive,
            message: check2.message
          });
          status.dirty();
        }
      } else if (check2.kind === "multipleOf") {
        if (input2.data % check2.value !== BigInt(0)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.not_multiple_of,
            multipleOf: check2.value,
            message: check2.message
          });
          status.dirty();
        }
      } else {
        util.assertNever(check2);
      }
    }
    return { status: status.value, value: input2.data };
  }
  _getInvalidInput(input2) {
    const ctx = this._getOrReturnCtx(input2);
    addIssueToContext(ctx, {
      code: ZodIssueCode.invalid_type,
      expected: ZodParsedType.bigint,
      received: ctx.parsedType
    });
    return INVALID;
  }
  gte(value, message) {
    return this.setLimit("min", value, true, errorUtil.toString(message));
  }
  gt(value, message) {
    return this.setLimit("min", value, false, errorUtil.toString(message));
  }
  lte(value, message) {
    return this.setLimit("max", value, true, errorUtil.toString(message));
  }
  lt(value, message) {
    return this.setLimit("max", value, false, errorUtil.toString(message));
  }
  setLimit(kind, value, inclusive, message) {
    return new _ZodBigInt({
      ...this._def,
      checks: [
        ...this._def.checks,
        {
          kind,
          value,
          inclusive,
          message: errorUtil.toString(message)
        }
      ]
    });
  }
  _addCheck(check2) {
    return new _ZodBigInt({
      ...this._def,
      checks: [...this._def.checks, check2]
    });
  }
  positive(message) {
    return this._addCheck({
      kind: "min",
      value: BigInt(0),
      inclusive: false,
      message: errorUtil.toString(message)
    });
  }
  negative(message) {
    return this._addCheck({
      kind: "max",
      value: BigInt(0),
      inclusive: false,
      message: errorUtil.toString(message)
    });
  }
  nonpositive(message) {
    return this._addCheck({
      kind: "max",
      value: BigInt(0),
      inclusive: true,
      message: errorUtil.toString(message)
    });
  }
  nonnegative(message) {
    return this._addCheck({
      kind: "min",
      value: BigInt(0),
      inclusive: true,
      message: errorUtil.toString(message)
    });
  }
  multipleOf(value, message) {
    return this._addCheck({
      kind: "multipleOf",
      value,
      message: errorUtil.toString(message)
    });
  }
  get minValue() {
    let min = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "min") {
        if (min === null || ch.value > min)
          min = ch.value;
      }
    }
    return min;
  }
  get maxValue() {
    let max = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "max") {
        if (max === null || ch.value < max)
          max = ch.value;
      }
    }
    return max;
  }
};
ZodBigInt.create = (params) => {
  return new ZodBigInt({
    checks: [],
    typeName: ZodFirstPartyTypeKind.ZodBigInt,
    coerce: params?.coerce ?? false,
    ...processCreateParams(params)
  });
};
var ZodBoolean2 = class extends ZodType2 {
  _parse(input2) {
    if (this._def.coerce) {
      input2.data = Boolean(input2.data);
    }
    const parsedType2 = this._getType(input2);
    if (parsedType2 !== ZodParsedType.boolean) {
      const ctx = this._getOrReturnCtx(input2);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.boolean,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return OK(input2.data);
  }
};
ZodBoolean2.create = (params) => {
  return new ZodBoolean2({
    typeName: ZodFirstPartyTypeKind.ZodBoolean,
    coerce: params?.coerce || false,
    ...processCreateParams(params)
  });
};
var ZodDate = class _ZodDate extends ZodType2 {
  _parse(input2) {
    if (this._def.coerce) {
      input2.data = new Date(input2.data);
    }
    const parsedType2 = this._getType(input2);
    if (parsedType2 !== ZodParsedType.date) {
      const ctx2 = this._getOrReturnCtx(input2);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.date,
        received: ctx2.parsedType
      });
      return INVALID;
    }
    if (Number.isNaN(input2.data.getTime())) {
      const ctx2 = this._getOrReturnCtx(input2);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_date
      });
      return INVALID;
    }
    const status = new ParseStatus();
    let ctx = void 0;
    for (const check2 of this._def.checks) {
      if (check2.kind === "min") {
        if (input2.data.getTime() < check2.value) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_small,
            message: check2.message,
            inclusive: true,
            exact: false,
            minimum: check2.value,
            type: "date"
          });
          status.dirty();
        }
      } else if (check2.kind === "max") {
        if (input2.data.getTime() > check2.value) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_big,
            message: check2.message,
            inclusive: true,
            exact: false,
            maximum: check2.value,
            type: "date"
          });
          status.dirty();
        }
      } else {
        util.assertNever(check2);
      }
    }
    return {
      status: status.value,
      value: new Date(input2.data.getTime())
    };
  }
  _addCheck(check2) {
    return new _ZodDate({
      ...this._def,
      checks: [...this._def.checks, check2]
    });
  }
  min(minDate, message) {
    return this._addCheck({
      kind: "min",
      value: minDate.getTime(),
      message: errorUtil.toString(message)
    });
  }
  max(maxDate, message) {
    return this._addCheck({
      kind: "max",
      value: maxDate.getTime(),
      message: errorUtil.toString(message)
    });
  }
  get minDate() {
    let min = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "min") {
        if (min === null || ch.value > min)
          min = ch.value;
      }
    }
    return min != null ? new Date(min) : null;
  }
  get maxDate() {
    let max = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "max") {
        if (max === null || ch.value < max)
          max = ch.value;
      }
    }
    return max != null ? new Date(max) : null;
  }
};
ZodDate.create = (params) => {
  return new ZodDate({
    checks: [],
    coerce: params?.coerce || false,
    typeName: ZodFirstPartyTypeKind.ZodDate,
    ...processCreateParams(params)
  });
};
var ZodSymbol = class extends ZodType2 {
  _parse(input2) {
    const parsedType2 = this._getType(input2);
    if (parsedType2 !== ZodParsedType.symbol) {
      const ctx = this._getOrReturnCtx(input2);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.symbol,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return OK(input2.data);
  }
};
ZodSymbol.create = (params) => {
  return new ZodSymbol({
    typeName: ZodFirstPartyTypeKind.ZodSymbol,
    ...processCreateParams(params)
  });
};
var ZodUndefined = class extends ZodType2 {
  _parse(input2) {
    const parsedType2 = this._getType(input2);
    if (parsedType2 !== ZodParsedType.undefined) {
      const ctx = this._getOrReturnCtx(input2);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.undefined,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return OK(input2.data);
  }
};
ZodUndefined.create = (params) => {
  return new ZodUndefined({
    typeName: ZodFirstPartyTypeKind.ZodUndefined,
    ...processCreateParams(params)
  });
};
var ZodNull2 = class extends ZodType2 {
  _parse(input2) {
    const parsedType2 = this._getType(input2);
    if (parsedType2 !== ZodParsedType.null) {
      const ctx = this._getOrReturnCtx(input2);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.null,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return OK(input2.data);
  }
};
ZodNull2.create = (params) => {
  return new ZodNull2({
    typeName: ZodFirstPartyTypeKind.ZodNull,
    ...processCreateParams(params)
  });
};
var ZodAny = class extends ZodType2 {
  constructor() {
    super(...arguments);
    this._any = true;
  }
  _parse(input2) {
    return OK(input2.data);
  }
};
ZodAny.create = (params) => {
  return new ZodAny({
    typeName: ZodFirstPartyTypeKind.ZodAny,
    ...processCreateParams(params)
  });
};
var ZodUnknown2 = class extends ZodType2 {
  constructor() {
    super(...arguments);
    this._unknown = true;
  }
  _parse(input2) {
    return OK(input2.data);
  }
};
ZodUnknown2.create = (params) => {
  return new ZodUnknown2({
    typeName: ZodFirstPartyTypeKind.ZodUnknown,
    ...processCreateParams(params)
  });
};
var ZodNever2 = class extends ZodType2 {
  _parse(input2) {
    const ctx = this._getOrReturnCtx(input2);
    addIssueToContext(ctx, {
      code: ZodIssueCode.invalid_type,
      expected: ZodParsedType.never,
      received: ctx.parsedType
    });
    return INVALID;
  }
};
ZodNever2.create = (params) => {
  return new ZodNever2({
    typeName: ZodFirstPartyTypeKind.ZodNever,
    ...processCreateParams(params)
  });
};
var ZodVoid = class extends ZodType2 {
  _parse(input2) {
    const parsedType2 = this._getType(input2);
    if (parsedType2 !== ZodParsedType.undefined) {
      const ctx = this._getOrReturnCtx(input2);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.void,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return OK(input2.data);
  }
};
ZodVoid.create = (params) => {
  return new ZodVoid({
    typeName: ZodFirstPartyTypeKind.ZodVoid,
    ...processCreateParams(params)
  });
};
var ZodArray2 = class _ZodArray extends ZodType2 {
  _parse(input2) {
    const { ctx, status } = this._processInputParams(input2);
    const def = this._def;
    if (ctx.parsedType !== ZodParsedType.array) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.array,
        received: ctx.parsedType
      });
      return INVALID;
    }
    if (def.exactLength !== null) {
      const tooBig = ctx.data.length > def.exactLength.value;
      const tooSmall = ctx.data.length < def.exactLength.value;
      if (tooBig || tooSmall) {
        addIssueToContext(ctx, {
          code: tooBig ? ZodIssueCode.too_big : ZodIssueCode.too_small,
          minimum: tooSmall ? def.exactLength.value : void 0,
          maximum: tooBig ? def.exactLength.value : void 0,
          type: "array",
          inclusive: true,
          exact: true,
          message: def.exactLength.message
        });
        status.dirty();
      }
    }
    if (def.minLength !== null) {
      if (ctx.data.length < def.minLength.value) {
        addIssueToContext(ctx, {
          code: ZodIssueCode.too_small,
          minimum: def.minLength.value,
          type: "array",
          inclusive: true,
          exact: false,
          message: def.minLength.message
        });
        status.dirty();
      }
    }
    if (def.maxLength !== null) {
      if (ctx.data.length > def.maxLength.value) {
        addIssueToContext(ctx, {
          code: ZodIssueCode.too_big,
          maximum: def.maxLength.value,
          type: "array",
          inclusive: true,
          exact: false,
          message: def.maxLength.message
        });
        status.dirty();
      }
    }
    if (ctx.common.async) {
      return Promise.all([...ctx.data].map((item, i) => {
        return def.type._parseAsync(new ParseInputLazyPath(ctx, item, ctx.path, i));
      })).then((result2) => {
        return ParseStatus.mergeArray(status, result2);
      });
    }
    const result = [...ctx.data].map((item, i) => {
      return def.type._parseSync(new ParseInputLazyPath(ctx, item, ctx.path, i));
    });
    return ParseStatus.mergeArray(status, result);
  }
  get element() {
    return this._def.type;
  }
  min(minLength, message) {
    return new _ZodArray({
      ...this._def,
      minLength: { value: minLength, message: errorUtil.toString(message) }
    });
  }
  max(maxLength, message) {
    return new _ZodArray({
      ...this._def,
      maxLength: { value: maxLength, message: errorUtil.toString(message) }
    });
  }
  length(len, message) {
    return new _ZodArray({
      ...this._def,
      exactLength: { value: len, message: errorUtil.toString(message) }
    });
  }
  nonempty(message) {
    return this.min(1, message);
  }
};
ZodArray2.create = (schema, params) => {
  return new ZodArray2({
    type: schema,
    minLength: null,
    maxLength: null,
    exactLength: null,
    typeName: ZodFirstPartyTypeKind.ZodArray,
    ...processCreateParams(params)
  });
};
function deepPartialify(schema) {
  if (schema instanceof ZodObject2) {
    const newShape = {};
    for (const key in schema.shape) {
      const fieldSchema = schema.shape[key];
      newShape[key] = ZodOptional2.create(deepPartialify(fieldSchema));
    }
    return new ZodObject2({
      ...schema._def,
      shape: () => newShape
    });
  } else if (schema instanceof ZodArray2) {
    return new ZodArray2({
      ...schema._def,
      type: deepPartialify(schema.element)
    });
  } else if (schema instanceof ZodOptional2) {
    return ZodOptional2.create(deepPartialify(schema.unwrap()));
  } else if (schema instanceof ZodNullable2) {
    return ZodNullable2.create(deepPartialify(schema.unwrap()));
  } else if (schema instanceof ZodTuple) {
    return ZodTuple.create(schema.items.map((item) => deepPartialify(item)));
  } else {
    return schema;
  }
}
var ZodObject2 = class _ZodObject extends ZodType2 {
  constructor() {
    super(...arguments);
    this._cached = null;
    this.nonstrict = this.passthrough;
    this.augment = this.extend;
  }
  _getCached() {
    if (this._cached !== null)
      return this._cached;
    const shape = this._def.shape();
    const keys = util.objectKeys(shape);
    this._cached = { shape, keys };
    return this._cached;
  }
  _parse(input2) {
    const parsedType2 = this._getType(input2);
    if (parsedType2 !== ZodParsedType.object) {
      const ctx2 = this._getOrReturnCtx(input2);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.object,
        received: ctx2.parsedType
      });
      return INVALID;
    }
    const { status, ctx } = this._processInputParams(input2);
    const { shape, keys: shapeKeys } = this._getCached();
    const extraKeys = [];
    if (!(this._def.catchall instanceof ZodNever2 && this._def.unknownKeys === "strip")) {
      for (const key in ctx.data) {
        if (!shapeKeys.includes(key)) {
          extraKeys.push(key);
        }
      }
    }
    const pairs = [];
    for (const key of shapeKeys) {
      const keyValidator = shape[key];
      const value = ctx.data[key];
      pairs.push({
        key: { status: "valid", value: key },
        value: keyValidator._parse(new ParseInputLazyPath(ctx, value, ctx.path, key)),
        alwaysSet: key in ctx.data
      });
    }
    if (this._def.catchall instanceof ZodNever2) {
      const unknownKeys = this._def.unknownKeys;
      if (unknownKeys === "passthrough") {
        for (const key of extraKeys) {
          pairs.push({
            key: { status: "valid", value: key },
            value: { status: "valid", value: ctx.data[key] }
          });
        }
      } else if (unknownKeys === "strict") {
        if (extraKeys.length > 0) {
          addIssueToContext(ctx, {
            code: ZodIssueCode.unrecognized_keys,
            keys: extraKeys
          });
          status.dirty();
        }
      } else if (unknownKeys === "strip") {
      } else {
        throw new Error(`Internal ZodObject error: invalid unknownKeys value.`);
      }
    } else {
      const catchall = this._def.catchall;
      for (const key of extraKeys) {
        const value = ctx.data[key];
        pairs.push({
          key: { status: "valid", value: key },
          value: catchall._parse(
            new ParseInputLazyPath(ctx, value, ctx.path, key)
            //, ctx.child(key), value, getParsedType(value)
          ),
          alwaysSet: key in ctx.data
        });
      }
    }
    if (ctx.common.async) {
      return Promise.resolve().then(async () => {
        const syncPairs = [];
        for (const pair of pairs) {
          const key = await pair.key;
          const value = await pair.value;
          syncPairs.push({
            key,
            value,
            alwaysSet: pair.alwaysSet
          });
        }
        return syncPairs;
      }).then((syncPairs) => {
        return ParseStatus.mergeObjectSync(status, syncPairs);
      });
    } else {
      return ParseStatus.mergeObjectSync(status, pairs);
    }
  }
  get shape() {
    return this._def.shape();
  }
  strict(message) {
    errorUtil.errToObj;
    return new _ZodObject({
      ...this._def,
      unknownKeys: "strict",
      ...message !== void 0 ? {
        errorMap: (issue2, ctx) => {
          const defaultError = this._def.errorMap?.(issue2, ctx).message ?? ctx.defaultError;
          if (issue2.code === "unrecognized_keys")
            return {
              message: errorUtil.errToObj(message).message ?? defaultError
            };
          return {
            message: defaultError
          };
        }
      } : {}
    });
  }
  strip() {
    return new _ZodObject({
      ...this._def,
      unknownKeys: "strip"
    });
  }
  passthrough() {
    return new _ZodObject({
      ...this._def,
      unknownKeys: "passthrough"
    });
  }
  // const AugmentFactory =
  //   <Def extends ZodObjectDef>(def: Def) =>
  //   <Augmentation extends ZodRawShape>(
  //     augmentation: Augmentation
  //   ): ZodObject<
  //     extendShape<ReturnType<Def["shape"]>, Augmentation>,
  //     Def["unknownKeys"],
  //     Def["catchall"]
  //   > => {
  //     return new ZodObject({
  //       ...def,
  //       shape: () => ({
  //         ...def.shape(),
  //         ...augmentation,
  //       }),
  //     }) as any;
  //   };
  extend(augmentation) {
    return new _ZodObject({
      ...this._def,
      shape: () => ({
        ...this._def.shape(),
        ...augmentation
      })
    });
  }
  /**
   * Prior to zod@1.0.12 there was a bug in the
   * inferred type of merged objects. Please
   * upgrade if you are experiencing issues.
   */
  merge(merging) {
    const merged = new _ZodObject({
      unknownKeys: merging._def.unknownKeys,
      catchall: merging._def.catchall,
      shape: () => ({
        ...this._def.shape(),
        ...merging._def.shape()
      }),
      typeName: ZodFirstPartyTypeKind.ZodObject
    });
    return merged;
  }
  // merge<
  //   Incoming extends AnyZodObject,
  //   Augmentation extends Incoming["shape"],
  //   NewOutput extends {
  //     [k in keyof Augmentation | keyof Output]: k extends keyof Augmentation
  //       ? Augmentation[k]["_output"]
  //       : k extends keyof Output
  //       ? Output[k]
  //       : never;
  //   },
  //   NewInput extends {
  //     [k in keyof Augmentation | keyof Input]: k extends keyof Augmentation
  //       ? Augmentation[k]["_input"]
  //       : k extends keyof Input
  //       ? Input[k]
  //       : never;
  //   }
  // >(
  //   merging: Incoming
  // ): ZodObject<
  //   extendShape<T, ReturnType<Incoming["_def"]["shape"]>>,
  //   Incoming["_def"]["unknownKeys"],
  //   Incoming["_def"]["catchall"],
  //   NewOutput,
  //   NewInput
  // > {
  //   const merged: any = new ZodObject({
  //     unknownKeys: merging._def.unknownKeys,
  //     catchall: merging._def.catchall,
  //     shape: () =>
  //       objectUtil.mergeShapes(this._def.shape(), merging._def.shape()),
  //     typeName: ZodFirstPartyTypeKind.ZodObject,
  //   }) as any;
  //   return merged;
  // }
  setKey(key, schema) {
    return this.augment({ [key]: schema });
  }
  // merge<Incoming extends AnyZodObject>(
  //   merging: Incoming
  // ): //ZodObject<T & Incoming["_shape"], UnknownKeys, Catchall> = (merging) => {
  // ZodObject<
  //   extendShape<T, ReturnType<Incoming["_def"]["shape"]>>,
  //   Incoming["_def"]["unknownKeys"],
  //   Incoming["_def"]["catchall"]
  // > {
  //   // const mergedShape = objectUtil.mergeShapes(
  //   //   this._def.shape(),
  //   //   merging._def.shape()
  //   // );
  //   const merged: any = new ZodObject({
  //     unknownKeys: merging._def.unknownKeys,
  //     catchall: merging._def.catchall,
  //     shape: () =>
  //       objectUtil.mergeShapes(this._def.shape(), merging._def.shape()),
  //     typeName: ZodFirstPartyTypeKind.ZodObject,
  //   }) as any;
  //   return merged;
  // }
  catchall(index) {
    return new _ZodObject({
      ...this._def,
      catchall: index
    });
  }
  pick(mask) {
    const shape = {};
    for (const key of util.objectKeys(mask)) {
      if (mask[key] && this.shape[key]) {
        shape[key] = this.shape[key];
      }
    }
    return new _ZodObject({
      ...this._def,
      shape: () => shape
    });
  }
  omit(mask) {
    const shape = {};
    for (const key of util.objectKeys(this.shape)) {
      if (!mask[key]) {
        shape[key] = this.shape[key];
      }
    }
    return new _ZodObject({
      ...this._def,
      shape: () => shape
    });
  }
  /**
   * @deprecated
   */
  deepPartial() {
    return deepPartialify(this);
  }
  partial(mask) {
    const newShape = {};
    for (const key of util.objectKeys(this.shape)) {
      const fieldSchema = this.shape[key];
      if (mask && !mask[key]) {
        newShape[key] = fieldSchema;
      } else {
        newShape[key] = fieldSchema.optional();
      }
    }
    return new _ZodObject({
      ...this._def,
      shape: () => newShape
    });
  }
  required(mask) {
    const newShape = {};
    for (const key of util.objectKeys(this.shape)) {
      if (mask && !mask[key]) {
        newShape[key] = this.shape[key];
      } else {
        const fieldSchema = this.shape[key];
        let newField = fieldSchema;
        while (newField instanceof ZodOptional2) {
          newField = newField._def.innerType;
        }
        newShape[key] = newField;
      }
    }
    return new _ZodObject({
      ...this._def,
      shape: () => newShape
    });
  }
  keyof() {
    return createZodEnum(util.objectKeys(this.shape));
  }
};
ZodObject2.create = (shape, params) => {
  return new ZodObject2({
    shape: () => shape,
    unknownKeys: "strip",
    catchall: ZodNever2.create(),
    typeName: ZodFirstPartyTypeKind.ZodObject,
    ...processCreateParams(params)
  });
};
ZodObject2.strictCreate = (shape, params) => {
  return new ZodObject2({
    shape: () => shape,
    unknownKeys: "strict",
    catchall: ZodNever2.create(),
    typeName: ZodFirstPartyTypeKind.ZodObject,
    ...processCreateParams(params)
  });
};
ZodObject2.lazycreate = (shape, params) => {
  return new ZodObject2({
    shape,
    unknownKeys: "strip",
    catchall: ZodNever2.create(),
    typeName: ZodFirstPartyTypeKind.ZodObject,
    ...processCreateParams(params)
  });
};
var ZodUnion2 = class extends ZodType2 {
  _parse(input2) {
    const { ctx } = this._processInputParams(input2);
    const options = this._def.options;
    function handleResults(results) {
      for (const result of results) {
        if (result.result.status === "valid") {
          return result.result;
        }
      }
      for (const result of results) {
        if (result.result.status === "dirty") {
          ctx.common.issues.push(...result.ctx.common.issues);
          return result.result;
        }
      }
      const unionErrors = results.map((result) => new ZodError2(result.ctx.common.issues));
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_union,
        unionErrors
      });
      return INVALID;
    }
    if (ctx.common.async) {
      return Promise.all(options.map(async (option) => {
        const childCtx = {
          ...ctx,
          common: {
            ...ctx.common,
            issues: []
          },
          parent: null
        };
        return {
          result: await option._parseAsync({
            data: ctx.data,
            path: ctx.path,
            parent: childCtx
          }),
          ctx: childCtx
        };
      })).then(handleResults);
    } else {
      let dirty = void 0;
      const issues = [];
      for (const option of options) {
        const childCtx = {
          ...ctx,
          common: {
            ...ctx.common,
            issues: []
          },
          parent: null
        };
        const result = option._parseSync({
          data: ctx.data,
          path: ctx.path,
          parent: childCtx
        });
        if (result.status === "valid") {
          return result;
        } else if (result.status === "dirty" && !dirty) {
          dirty = { result, ctx: childCtx };
        }
        if (childCtx.common.issues.length) {
          issues.push(childCtx.common.issues);
        }
      }
      if (dirty) {
        ctx.common.issues.push(...dirty.ctx.common.issues);
        return dirty.result;
      }
      const unionErrors = issues.map((issues2) => new ZodError2(issues2));
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_union,
        unionErrors
      });
      return INVALID;
    }
  }
  get options() {
    return this._def.options;
  }
};
ZodUnion2.create = (types, params) => {
  return new ZodUnion2({
    options: types,
    typeName: ZodFirstPartyTypeKind.ZodUnion,
    ...processCreateParams(params)
  });
};
var getDiscriminator = (type) => {
  if (type instanceof ZodLazy) {
    return getDiscriminator(type.schema);
  } else if (type instanceof ZodEffects) {
    return getDiscriminator(type.innerType());
  } else if (type instanceof ZodLiteral2) {
    return [type.value];
  } else if (type instanceof ZodEnum2) {
    return type.options;
  } else if (type instanceof ZodNativeEnum) {
    return util.objectValues(type.enum);
  } else if (type instanceof ZodDefault2) {
    return getDiscriminator(type._def.innerType);
  } else if (type instanceof ZodUndefined) {
    return [void 0];
  } else if (type instanceof ZodNull2) {
    return [null];
  } else if (type instanceof ZodOptional2) {
    return [void 0, ...getDiscriminator(type.unwrap())];
  } else if (type instanceof ZodNullable2) {
    return [null, ...getDiscriminator(type.unwrap())];
  } else if (type instanceof ZodBranded) {
    return getDiscriminator(type.unwrap());
  } else if (type instanceof ZodReadonly2) {
    return getDiscriminator(type.unwrap());
  } else if (type instanceof ZodCatch2) {
    return getDiscriminator(type._def.innerType);
  } else {
    return [];
  }
};
var ZodDiscriminatedUnion = class _ZodDiscriminatedUnion extends ZodType2 {
  _parse(input2) {
    const { ctx } = this._processInputParams(input2);
    if (ctx.parsedType !== ZodParsedType.object) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.object,
        received: ctx.parsedType
      });
      return INVALID;
    }
    const discriminator = this.discriminator;
    const discriminatorValue = ctx.data[discriminator];
    const option = this.optionsMap.get(discriminatorValue);
    if (!option) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_union_discriminator,
        options: Array.from(this.optionsMap.keys()),
        path: [discriminator]
      });
      return INVALID;
    }
    if (ctx.common.async) {
      return option._parseAsync({
        data: ctx.data,
        path: ctx.path,
        parent: ctx
      });
    } else {
      return option._parseSync({
        data: ctx.data,
        path: ctx.path,
        parent: ctx
      });
    }
  }
  get discriminator() {
    return this._def.discriminator;
  }
  get options() {
    return this._def.options;
  }
  get optionsMap() {
    return this._def.optionsMap;
  }
  /**
   * The constructor of the discriminated union schema. Its behaviour is very similar to that of the normal z.union() constructor.
   * However, it only allows a union of objects, all of which need to share a discriminator property. This property must
   * have a different value for each object in the union.
   * @param discriminator the name of the discriminator property
   * @param types an array of object schemas
   * @param params
   */
  static create(discriminator, options, params) {
    const optionsMap = /* @__PURE__ */ new Map();
    for (const type of options) {
      const discriminatorValues = getDiscriminator(type.shape[discriminator]);
      if (!discriminatorValues.length) {
        throw new Error(`A discriminator value for key \`${discriminator}\` could not be extracted from all schema options`);
      }
      for (const value of discriminatorValues) {
        if (optionsMap.has(value)) {
          throw new Error(`Discriminator property ${String(discriminator)} has duplicate value ${String(value)}`);
        }
        optionsMap.set(value, type);
      }
    }
    return new _ZodDiscriminatedUnion({
      typeName: ZodFirstPartyTypeKind.ZodDiscriminatedUnion,
      discriminator,
      options,
      optionsMap,
      ...processCreateParams(params)
    });
  }
};
function mergeValues2(a, b) {
  const aType = getParsedType2(a);
  const bType = getParsedType2(b);
  if (a === b) {
    return { valid: true, data: a };
  } else if (aType === ZodParsedType.object && bType === ZodParsedType.object) {
    const bKeys = util.objectKeys(b);
    const sharedKeys = util.objectKeys(a).filter((key) => bKeys.indexOf(key) !== -1);
    const newObj = { ...a, ...b };
    for (const key of sharedKeys) {
      const sharedValue = mergeValues2(a[key], b[key]);
      if (!sharedValue.valid) {
        return { valid: false };
      }
      newObj[key] = sharedValue.data;
    }
    return { valid: true, data: newObj };
  } else if (aType === ZodParsedType.array && bType === ZodParsedType.array) {
    if (a.length !== b.length) {
      return { valid: false };
    }
    const newArray = [];
    for (let index = 0; index < a.length; index++) {
      const itemA = a[index];
      const itemB = b[index];
      const sharedValue = mergeValues2(itemA, itemB);
      if (!sharedValue.valid) {
        return { valid: false };
      }
      newArray.push(sharedValue.data);
    }
    return { valid: true, data: newArray };
  } else if (aType === ZodParsedType.date && bType === ZodParsedType.date && +a === +b) {
    return { valid: true, data: a };
  } else {
    return { valid: false };
  }
}
var ZodIntersection2 = class extends ZodType2 {
  _parse(input2) {
    const { status, ctx } = this._processInputParams(input2);
    const handleParsed = (parsedLeft, parsedRight) => {
      if (isAborted(parsedLeft) || isAborted(parsedRight)) {
        return INVALID;
      }
      const merged = mergeValues2(parsedLeft.value, parsedRight.value);
      if (!merged.valid) {
        addIssueToContext(ctx, {
          code: ZodIssueCode.invalid_intersection_types
        });
        return INVALID;
      }
      if (isDirty(parsedLeft) || isDirty(parsedRight)) {
        status.dirty();
      }
      return { status: status.value, value: merged.data };
    };
    if (ctx.common.async) {
      return Promise.all([
        this._def.left._parseAsync({
          data: ctx.data,
          path: ctx.path,
          parent: ctx
        }),
        this._def.right._parseAsync({
          data: ctx.data,
          path: ctx.path,
          parent: ctx
        })
      ]).then(([left, right]) => handleParsed(left, right));
    } else {
      return handleParsed(this._def.left._parseSync({
        data: ctx.data,
        path: ctx.path,
        parent: ctx
      }), this._def.right._parseSync({
        data: ctx.data,
        path: ctx.path,
        parent: ctx
      }));
    }
  }
};
ZodIntersection2.create = (left, right, params) => {
  return new ZodIntersection2({
    left,
    right,
    typeName: ZodFirstPartyTypeKind.ZodIntersection,
    ...processCreateParams(params)
  });
};
var ZodTuple = class _ZodTuple extends ZodType2 {
  _parse(input2) {
    const { status, ctx } = this._processInputParams(input2);
    if (ctx.parsedType !== ZodParsedType.array) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.array,
        received: ctx.parsedType
      });
      return INVALID;
    }
    if (ctx.data.length < this._def.items.length) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.too_small,
        minimum: this._def.items.length,
        inclusive: true,
        exact: false,
        type: "array"
      });
      return INVALID;
    }
    const rest = this._def.rest;
    if (!rest && ctx.data.length > this._def.items.length) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.too_big,
        maximum: this._def.items.length,
        inclusive: true,
        exact: false,
        type: "array"
      });
      status.dirty();
    }
    const items = [...ctx.data].map((item, itemIndex) => {
      const schema = this._def.items[itemIndex] || this._def.rest;
      if (!schema)
        return null;
      return schema._parse(new ParseInputLazyPath(ctx, item, ctx.path, itemIndex));
    }).filter((x) => !!x);
    if (ctx.common.async) {
      return Promise.all(items).then((results) => {
        return ParseStatus.mergeArray(status, results);
      });
    } else {
      return ParseStatus.mergeArray(status, items);
    }
  }
  get items() {
    return this._def.items;
  }
  rest(rest) {
    return new _ZodTuple({
      ...this._def,
      rest
    });
  }
};
ZodTuple.create = (schemas, params) => {
  if (!Array.isArray(schemas)) {
    throw new Error("You must pass an array of schemas to z.tuple([ ... ])");
  }
  return new ZodTuple({
    items: schemas,
    typeName: ZodFirstPartyTypeKind.ZodTuple,
    rest: null,
    ...processCreateParams(params)
  });
};
var ZodRecord2 = class _ZodRecord extends ZodType2 {
  get keySchema() {
    return this._def.keyType;
  }
  get valueSchema() {
    return this._def.valueType;
  }
  _parse(input2) {
    const { status, ctx } = this._processInputParams(input2);
    if (ctx.parsedType !== ZodParsedType.object) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.object,
        received: ctx.parsedType
      });
      return INVALID;
    }
    const pairs = [];
    const keyType = this._def.keyType;
    const valueType = this._def.valueType;
    for (const key in ctx.data) {
      pairs.push({
        key: keyType._parse(new ParseInputLazyPath(ctx, key, ctx.path, key)),
        value: valueType._parse(new ParseInputLazyPath(ctx, ctx.data[key], ctx.path, key)),
        alwaysSet: key in ctx.data
      });
    }
    if (ctx.common.async) {
      return ParseStatus.mergeObjectAsync(status, pairs);
    } else {
      return ParseStatus.mergeObjectSync(status, pairs);
    }
  }
  get element() {
    return this._def.valueType;
  }
  static create(first, second, third) {
    if (second instanceof ZodType2) {
      return new _ZodRecord({
        keyType: first,
        valueType: second,
        typeName: ZodFirstPartyTypeKind.ZodRecord,
        ...processCreateParams(third)
      });
    }
    return new _ZodRecord({
      keyType: ZodString2.create(),
      valueType: first,
      typeName: ZodFirstPartyTypeKind.ZodRecord,
      ...processCreateParams(second)
    });
  }
};
var ZodMap = class extends ZodType2 {
  get keySchema() {
    return this._def.keyType;
  }
  get valueSchema() {
    return this._def.valueType;
  }
  _parse(input2) {
    const { status, ctx } = this._processInputParams(input2);
    if (ctx.parsedType !== ZodParsedType.map) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.map,
        received: ctx.parsedType
      });
      return INVALID;
    }
    const keyType = this._def.keyType;
    const valueType = this._def.valueType;
    const pairs = [...ctx.data.entries()].map(([key, value], index) => {
      return {
        key: keyType._parse(new ParseInputLazyPath(ctx, key, ctx.path, [index, "key"])),
        value: valueType._parse(new ParseInputLazyPath(ctx, value, ctx.path, [index, "value"]))
      };
    });
    if (ctx.common.async) {
      const finalMap = /* @__PURE__ */ new Map();
      return Promise.resolve().then(async () => {
        for (const pair of pairs) {
          const key = await pair.key;
          const value = await pair.value;
          if (key.status === "aborted" || value.status === "aborted") {
            return INVALID;
          }
          if (key.status === "dirty" || value.status === "dirty") {
            status.dirty();
          }
          finalMap.set(key.value, value.value);
        }
        return { status: status.value, value: finalMap };
      });
    } else {
      const finalMap = /* @__PURE__ */ new Map();
      for (const pair of pairs) {
        const key = pair.key;
        const value = pair.value;
        if (key.status === "aborted" || value.status === "aborted") {
          return INVALID;
        }
        if (key.status === "dirty" || value.status === "dirty") {
          status.dirty();
        }
        finalMap.set(key.value, value.value);
      }
      return { status: status.value, value: finalMap };
    }
  }
};
ZodMap.create = (keyType, valueType, params) => {
  return new ZodMap({
    valueType,
    keyType,
    typeName: ZodFirstPartyTypeKind.ZodMap,
    ...processCreateParams(params)
  });
};
var ZodSet = class _ZodSet extends ZodType2 {
  _parse(input2) {
    const { status, ctx } = this._processInputParams(input2);
    if (ctx.parsedType !== ZodParsedType.set) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.set,
        received: ctx.parsedType
      });
      return INVALID;
    }
    const def = this._def;
    if (def.minSize !== null) {
      if (ctx.data.size < def.minSize.value) {
        addIssueToContext(ctx, {
          code: ZodIssueCode.too_small,
          minimum: def.minSize.value,
          type: "set",
          inclusive: true,
          exact: false,
          message: def.minSize.message
        });
        status.dirty();
      }
    }
    if (def.maxSize !== null) {
      if (ctx.data.size > def.maxSize.value) {
        addIssueToContext(ctx, {
          code: ZodIssueCode.too_big,
          maximum: def.maxSize.value,
          type: "set",
          inclusive: true,
          exact: false,
          message: def.maxSize.message
        });
        status.dirty();
      }
    }
    const valueType = this._def.valueType;
    function finalizeSet(elements2) {
      const parsedSet = /* @__PURE__ */ new Set();
      for (const element of elements2) {
        if (element.status === "aborted")
          return INVALID;
        if (element.status === "dirty")
          status.dirty();
        parsedSet.add(element.value);
      }
      return { status: status.value, value: parsedSet };
    }
    const elements = [...ctx.data.values()].map((item, i) => valueType._parse(new ParseInputLazyPath(ctx, item, ctx.path, i)));
    if (ctx.common.async) {
      return Promise.all(elements).then((elements2) => finalizeSet(elements2));
    } else {
      return finalizeSet(elements);
    }
  }
  min(minSize, message) {
    return new _ZodSet({
      ...this._def,
      minSize: { value: minSize, message: errorUtil.toString(message) }
    });
  }
  max(maxSize, message) {
    return new _ZodSet({
      ...this._def,
      maxSize: { value: maxSize, message: errorUtil.toString(message) }
    });
  }
  size(size, message) {
    return this.min(size, message).max(size, message);
  }
  nonempty(message) {
    return this.min(1, message);
  }
};
ZodSet.create = (valueType, params) => {
  return new ZodSet({
    valueType,
    minSize: null,
    maxSize: null,
    typeName: ZodFirstPartyTypeKind.ZodSet,
    ...processCreateParams(params)
  });
};
var ZodFunction = class _ZodFunction extends ZodType2 {
  constructor() {
    super(...arguments);
    this.validate = this.implement;
  }
  _parse(input2) {
    const { ctx } = this._processInputParams(input2);
    if (ctx.parsedType !== ZodParsedType.function) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.function,
        received: ctx.parsedType
      });
      return INVALID;
    }
    function makeArgsIssue(args, error2) {
      return makeIssue({
        data: args,
        path: ctx.path,
        errorMaps: [ctx.common.contextualErrorMap, ctx.schemaErrorMap, getErrorMap(), en_default2].filter((x) => !!x),
        issueData: {
          code: ZodIssueCode.invalid_arguments,
          argumentsError: error2
        }
      });
    }
    function makeReturnsIssue(returns, error2) {
      return makeIssue({
        data: returns,
        path: ctx.path,
        errorMaps: [ctx.common.contextualErrorMap, ctx.schemaErrorMap, getErrorMap(), en_default2].filter((x) => !!x),
        issueData: {
          code: ZodIssueCode.invalid_return_type,
          returnTypeError: error2
        }
      });
    }
    const params = { errorMap: ctx.common.contextualErrorMap };
    const fn = ctx.data;
    if (this._def.returns instanceof ZodPromise) {
      const me = this;
      return OK(async function(...args) {
        const error2 = new ZodError2([]);
        const parsedArgs = await me._def.args.parseAsync(args, params).catch((e) => {
          error2.addIssue(makeArgsIssue(args, e));
          throw error2;
        });
        const result = await Reflect.apply(fn, this, parsedArgs);
        const parsedReturns = await me._def.returns._def.type.parseAsync(result, params).catch((e) => {
          error2.addIssue(makeReturnsIssue(result, e));
          throw error2;
        });
        return parsedReturns;
      });
    } else {
      const me = this;
      return OK(function(...args) {
        const parsedArgs = me._def.args.safeParse(args, params);
        if (!parsedArgs.success) {
          throw new ZodError2([makeArgsIssue(args, parsedArgs.error)]);
        }
        const result = Reflect.apply(fn, this, parsedArgs.data);
        const parsedReturns = me._def.returns.safeParse(result, params);
        if (!parsedReturns.success) {
          throw new ZodError2([makeReturnsIssue(result, parsedReturns.error)]);
        }
        return parsedReturns.data;
      });
    }
  }
  parameters() {
    return this._def.args;
  }
  returnType() {
    return this._def.returns;
  }
  args(...items) {
    return new _ZodFunction({
      ...this._def,
      args: ZodTuple.create(items).rest(ZodUnknown2.create())
    });
  }
  returns(returnType) {
    return new _ZodFunction({
      ...this._def,
      returns: returnType
    });
  }
  implement(func) {
    const validatedFunc = this.parse(func);
    return validatedFunc;
  }
  strictImplement(func) {
    const validatedFunc = this.parse(func);
    return validatedFunc;
  }
  static create(args, returns, params) {
    return new _ZodFunction({
      args: args ? args : ZodTuple.create([]).rest(ZodUnknown2.create()),
      returns: returns || ZodUnknown2.create(),
      typeName: ZodFirstPartyTypeKind.ZodFunction,
      ...processCreateParams(params)
    });
  }
};
var ZodLazy = class extends ZodType2 {
  get schema() {
    return this._def.getter();
  }
  _parse(input2) {
    const { ctx } = this._processInputParams(input2);
    const lazySchema = this._def.getter();
    return lazySchema._parse({ data: ctx.data, path: ctx.path, parent: ctx });
  }
};
ZodLazy.create = (getter, params) => {
  return new ZodLazy({
    getter,
    typeName: ZodFirstPartyTypeKind.ZodLazy,
    ...processCreateParams(params)
  });
};
var ZodLiteral2 = class extends ZodType2 {
  _parse(input2) {
    if (input2.data !== this._def.value) {
      const ctx = this._getOrReturnCtx(input2);
      addIssueToContext(ctx, {
        received: ctx.data,
        code: ZodIssueCode.invalid_literal,
        expected: this._def.value
      });
      return INVALID;
    }
    return { status: "valid", value: input2.data };
  }
  get value() {
    return this._def.value;
  }
};
ZodLiteral2.create = (value, params) => {
  return new ZodLiteral2({
    value,
    typeName: ZodFirstPartyTypeKind.ZodLiteral,
    ...processCreateParams(params)
  });
};
function createZodEnum(values, params) {
  return new ZodEnum2({
    values,
    typeName: ZodFirstPartyTypeKind.ZodEnum,
    ...processCreateParams(params)
  });
}
var ZodEnum2 = class _ZodEnum extends ZodType2 {
  _parse(input2) {
    if (typeof input2.data !== "string") {
      const ctx = this._getOrReturnCtx(input2);
      const expectedValues = this._def.values;
      addIssueToContext(ctx, {
        expected: util.joinValues(expectedValues),
        received: ctx.parsedType,
        code: ZodIssueCode.invalid_type
      });
      return INVALID;
    }
    if (!this._cache) {
      this._cache = new Set(this._def.values);
    }
    if (!this._cache.has(input2.data)) {
      const ctx = this._getOrReturnCtx(input2);
      const expectedValues = this._def.values;
      addIssueToContext(ctx, {
        received: ctx.data,
        code: ZodIssueCode.invalid_enum_value,
        options: expectedValues
      });
      return INVALID;
    }
    return OK(input2.data);
  }
  get options() {
    return this._def.values;
  }
  get enum() {
    const enumValues = {};
    for (const val of this._def.values) {
      enumValues[val] = val;
    }
    return enumValues;
  }
  get Values() {
    const enumValues = {};
    for (const val of this._def.values) {
      enumValues[val] = val;
    }
    return enumValues;
  }
  get Enum() {
    const enumValues = {};
    for (const val of this._def.values) {
      enumValues[val] = val;
    }
    return enumValues;
  }
  extract(values, newDef = this._def) {
    return _ZodEnum.create(values, {
      ...this._def,
      ...newDef
    });
  }
  exclude(values, newDef = this._def) {
    return _ZodEnum.create(this.options.filter((opt) => !values.includes(opt)), {
      ...this._def,
      ...newDef
    });
  }
};
ZodEnum2.create = createZodEnum;
var ZodNativeEnum = class extends ZodType2 {
  _parse(input2) {
    const nativeEnumValues = util.getValidEnumValues(this._def.values);
    const ctx = this._getOrReturnCtx(input2);
    if (ctx.parsedType !== ZodParsedType.string && ctx.parsedType !== ZodParsedType.number) {
      const expectedValues = util.objectValues(nativeEnumValues);
      addIssueToContext(ctx, {
        expected: util.joinValues(expectedValues),
        received: ctx.parsedType,
        code: ZodIssueCode.invalid_type
      });
      return INVALID;
    }
    if (!this._cache) {
      this._cache = new Set(util.getValidEnumValues(this._def.values));
    }
    if (!this._cache.has(input2.data)) {
      const expectedValues = util.objectValues(nativeEnumValues);
      addIssueToContext(ctx, {
        received: ctx.data,
        code: ZodIssueCode.invalid_enum_value,
        options: expectedValues
      });
      return INVALID;
    }
    return OK(input2.data);
  }
  get enum() {
    return this._def.values;
  }
};
ZodNativeEnum.create = (values, params) => {
  return new ZodNativeEnum({
    values,
    typeName: ZodFirstPartyTypeKind.ZodNativeEnum,
    ...processCreateParams(params)
  });
};
var ZodPromise = class extends ZodType2 {
  unwrap() {
    return this._def.type;
  }
  _parse(input2) {
    const { ctx } = this._processInputParams(input2);
    if (ctx.parsedType !== ZodParsedType.promise && ctx.common.async === false) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.promise,
        received: ctx.parsedType
      });
      return INVALID;
    }
    const promisified = ctx.parsedType === ZodParsedType.promise ? ctx.data : Promise.resolve(ctx.data);
    return OK(promisified.then((data) => {
      return this._def.type.parseAsync(data, {
        path: ctx.path,
        errorMap: ctx.common.contextualErrorMap
      });
    }));
  }
};
ZodPromise.create = (schema, params) => {
  return new ZodPromise({
    type: schema,
    typeName: ZodFirstPartyTypeKind.ZodPromise,
    ...processCreateParams(params)
  });
};
var ZodEffects = class extends ZodType2 {
  innerType() {
    return this._def.schema;
  }
  sourceType() {
    return this._def.schema._def.typeName === ZodFirstPartyTypeKind.ZodEffects ? this._def.schema.sourceType() : this._def.schema;
  }
  _parse(input2) {
    const { status, ctx } = this._processInputParams(input2);
    const effect = this._def.effect || null;
    const checkCtx = {
      addIssue: (arg) => {
        addIssueToContext(ctx, arg);
        if (arg.fatal) {
          status.abort();
        } else {
          status.dirty();
        }
      },
      get path() {
        return ctx.path;
      }
    };
    checkCtx.addIssue = checkCtx.addIssue.bind(checkCtx);
    if (effect.type === "preprocess") {
      const processed = effect.transform(ctx.data, checkCtx);
      if (ctx.common.async) {
        return Promise.resolve(processed).then(async (processed2) => {
          if (status.value === "aborted")
            return INVALID;
          const result = await this._def.schema._parseAsync({
            data: processed2,
            path: ctx.path,
            parent: ctx
          });
          if (result.status === "aborted")
            return INVALID;
          if (result.status === "dirty")
            return DIRTY(result.value);
          if (status.value === "dirty")
            return DIRTY(result.value);
          return result;
        });
      } else {
        if (status.value === "aborted")
          return INVALID;
        const result = this._def.schema._parseSync({
          data: processed,
          path: ctx.path,
          parent: ctx
        });
        if (result.status === "aborted")
          return INVALID;
        if (result.status === "dirty")
          return DIRTY(result.value);
        if (status.value === "dirty")
          return DIRTY(result.value);
        return result;
      }
    }
    if (effect.type === "refinement") {
      const executeRefinement = (acc) => {
        const result = effect.refinement(acc, checkCtx);
        if (ctx.common.async) {
          return Promise.resolve(result);
        }
        if (result instanceof Promise) {
          throw new Error("Async refinement encountered during synchronous parse operation. Use .parseAsync instead.");
        }
        return acc;
      };
      if (ctx.common.async === false) {
        const inner = this._def.schema._parseSync({
          data: ctx.data,
          path: ctx.path,
          parent: ctx
        });
        if (inner.status === "aborted")
          return INVALID;
        if (inner.status === "dirty")
          status.dirty();
        executeRefinement(inner.value);
        return { status: status.value, value: inner.value };
      } else {
        return this._def.schema._parseAsync({ data: ctx.data, path: ctx.path, parent: ctx }).then((inner) => {
          if (inner.status === "aborted")
            return INVALID;
          if (inner.status === "dirty")
            status.dirty();
          return executeRefinement(inner.value).then(() => {
            return { status: status.value, value: inner.value };
          });
        });
      }
    }
    if (effect.type === "transform") {
      if (ctx.common.async === false) {
        const base = this._def.schema._parseSync({
          data: ctx.data,
          path: ctx.path,
          parent: ctx
        });
        if (!isValid(base))
          return INVALID;
        const result = effect.transform(base.value, checkCtx);
        if (result instanceof Promise) {
          throw new Error(`Asynchronous transform encountered during synchronous parse operation. Use .parseAsync instead.`);
        }
        return { status: status.value, value: result };
      } else {
        return this._def.schema._parseAsync({ data: ctx.data, path: ctx.path, parent: ctx }).then((base) => {
          if (!isValid(base))
            return INVALID;
          return Promise.resolve(effect.transform(base.value, checkCtx)).then((result) => ({
            status: status.value,
            value: result
          }));
        });
      }
    }
    util.assertNever(effect);
  }
};
ZodEffects.create = (schema, effect, params) => {
  return new ZodEffects({
    schema,
    typeName: ZodFirstPartyTypeKind.ZodEffects,
    effect,
    ...processCreateParams(params)
  });
};
ZodEffects.createWithPreprocess = (preprocess2, schema, params) => {
  return new ZodEffects({
    schema,
    effect: { type: "preprocess", transform: preprocess2 },
    typeName: ZodFirstPartyTypeKind.ZodEffects,
    ...processCreateParams(params)
  });
};
var ZodOptional2 = class extends ZodType2 {
  _parse(input2) {
    const parsedType2 = this._getType(input2);
    if (parsedType2 === ZodParsedType.undefined) {
      return OK(void 0);
    }
    return this._def.innerType._parse(input2);
  }
  unwrap() {
    return this._def.innerType;
  }
};
ZodOptional2.create = (type, params) => {
  return new ZodOptional2({
    innerType: type,
    typeName: ZodFirstPartyTypeKind.ZodOptional,
    ...processCreateParams(params)
  });
};
var ZodNullable2 = class extends ZodType2 {
  _parse(input2) {
    const parsedType2 = this._getType(input2);
    if (parsedType2 === ZodParsedType.null) {
      return OK(null);
    }
    return this._def.innerType._parse(input2);
  }
  unwrap() {
    return this._def.innerType;
  }
};
ZodNullable2.create = (type, params) => {
  return new ZodNullable2({
    innerType: type,
    typeName: ZodFirstPartyTypeKind.ZodNullable,
    ...processCreateParams(params)
  });
};
var ZodDefault2 = class extends ZodType2 {
  _parse(input2) {
    const { ctx } = this._processInputParams(input2);
    let data = ctx.data;
    if (ctx.parsedType === ZodParsedType.undefined) {
      data = this._def.defaultValue();
    }
    return this._def.innerType._parse({
      data,
      path: ctx.path,
      parent: ctx
    });
  }
  removeDefault() {
    return this._def.innerType;
  }
};
ZodDefault2.create = (type, params) => {
  return new ZodDefault2({
    innerType: type,
    typeName: ZodFirstPartyTypeKind.ZodDefault,
    defaultValue: typeof params.default === "function" ? params.default : () => params.default,
    ...processCreateParams(params)
  });
};
var ZodCatch2 = class extends ZodType2 {
  _parse(input2) {
    const { ctx } = this._processInputParams(input2);
    const newCtx = {
      ...ctx,
      common: {
        ...ctx.common,
        issues: []
      }
    };
    const result = this._def.innerType._parse({
      data: newCtx.data,
      path: newCtx.path,
      parent: {
        ...newCtx
      }
    });
    if (isAsync(result)) {
      return result.then((result2) => {
        return {
          status: "valid",
          value: result2.status === "valid" ? result2.value : this._def.catchValue({
            get error() {
              return new ZodError2(newCtx.common.issues);
            },
            input: newCtx.data
          })
        };
      });
    } else {
      return {
        status: "valid",
        value: result.status === "valid" ? result.value : this._def.catchValue({
          get error() {
            return new ZodError2(newCtx.common.issues);
          },
          input: newCtx.data
        })
      };
    }
  }
  removeCatch() {
    return this._def.innerType;
  }
};
ZodCatch2.create = (type, params) => {
  return new ZodCatch2({
    innerType: type,
    typeName: ZodFirstPartyTypeKind.ZodCatch,
    catchValue: typeof params.catch === "function" ? params.catch : () => params.catch,
    ...processCreateParams(params)
  });
};
var ZodNaN = class extends ZodType2 {
  _parse(input2) {
    const parsedType2 = this._getType(input2);
    if (parsedType2 !== ZodParsedType.nan) {
      const ctx = this._getOrReturnCtx(input2);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.nan,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return { status: "valid", value: input2.data };
  }
};
ZodNaN.create = (params) => {
  return new ZodNaN({
    typeName: ZodFirstPartyTypeKind.ZodNaN,
    ...processCreateParams(params)
  });
};
var BRAND = Symbol("zod_brand");
var ZodBranded = class extends ZodType2 {
  _parse(input2) {
    const { ctx } = this._processInputParams(input2);
    const data = ctx.data;
    return this._def.type._parse({
      data,
      path: ctx.path,
      parent: ctx
    });
  }
  unwrap() {
    return this._def.type;
  }
};
var ZodPipeline = class _ZodPipeline extends ZodType2 {
  _parse(input2) {
    const { status, ctx } = this._processInputParams(input2);
    if (ctx.common.async) {
      const handleAsync = async () => {
        const inResult = await this._def.in._parseAsync({
          data: ctx.data,
          path: ctx.path,
          parent: ctx
        });
        if (inResult.status === "aborted")
          return INVALID;
        if (inResult.status === "dirty") {
          status.dirty();
          return DIRTY(inResult.value);
        } else {
          return this._def.out._parseAsync({
            data: inResult.value,
            path: ctx.path,
            parent: ctx
          });
        }
      };
      return handleAsync();
    } else {
      const inResult = this._def.in._parseSync({
        data: ctx.data,
        path: ctx.path,
        parent: ctx
      });
      if (inResult.status === "aborted")
        return INVALID;
      if (inResult.status === "dirty") {
        status.dirty();
        return {
          status: "dirty",
          value: inResult.value
        };
      } else {
        return this._def.out._parseSync({
          data: inResult.value,
          path: ctx.path,
          parent: ctx
        });
      }
    }
  }
  static create(a, b) {
    return new _ZodPipeline({
      in: a,
      out: b,
      typeName: ZodFirstPartyTypeKind.ZodPipeline
    });
  }
};
var ZodReadonly2 = class extends ZodType2 {
  _parse(input2) {
    const result = this._def.innerType._parse(input2);
    const freeze = (data) => {
      if (isValid(data)) {
        data.value = Object.freeze(data.value);
      }
      return data;
    };
    return isAsync(result) ? result.then((data) => freeze(data)) : freeze(result);
  }
  unwrap() {
    return this._def.innerType;
  }
};
ZodReadonly2.create = (type, params) => {
  return new ZodReadonly2({
    innerType: type,
    typeName: ZodFirstPartyTypeKind.ZodReadonly,
    ...processCreateParams(params)
  });
};
function cleanParams(params, data) {
  const p = typeof params === "function" ? params(data) : typeof params === "string" ? { message: params } : params;
  const p2 = typeof p === "string" ? { message: p } : p;
  return p2;
}
function custom(check2, _params = {}, fatal) {
  if (check2)
    return ZodAny.create().superRefine((data, ctx) => {
      const r = check2(data);
      if (r instanceof Promise) {
        return r.then((r2) => {
          if (!r2) {
            const params = cleanParams(_params, data);
            const _fatal = params.fatal ?? fatal ?? true;
            ctx.addIssue({ code: "custom", ...params, fatal: _fatal });
          }
        });
      }
      if (!r) {
        const params = cleanParams(_params, data);
        const _fatal = params.fatal ?? fatal ?? true;
        ctx.addIssue({ code: "custom", ...params, fatal: _fatal });
      }
      return;
    });
  return ZodAny.create();
}
var late = {
  object: ZodObject2.lazycreate
};
var ZodFirstPartyTypeKind;
(function(ZodFirstPartyTypeKind2) {
  ZodFirstPartyTypeKind2["ZodString"] = "ZodString";
  ZodFirstPartyTypeKind2["ZodNumber"] = "ZodNumber";
  ZodFirstPartyTypeKind2["ZodNaN"] = "ZodNaN";
  ZodFirstPartyTypeKind2["ZodBigInt"] = "ZodBigInt";
  ZodFirstPartyTypeKind2["ZodBoolean"] = "ZodBoolean";
  ZodFirstPartyTypeKind2["ZodDate"] = "ZodDate";
  ZodFirstPartyTypeKind2["ZodSymbol"] = "ZodSymbol";
  ZodFirstPartyTypeKind2["ZodUndefined"] = "ZodUndefined";
  ZodFirstPartyTypeKind2["ZodNull"] = "ZodNull";
  ZodFirstPartyTypeKind2["ZodAny"] = "ZodAny";
  ZodFirstPartyTypeKind2["ZodUnknown"] = "ZodUnknown";
  ZodFirstPartyTypeKind2["ZodNever"] = "ZodNever";
  ZodFirstPartyTypeKind2["ZodVoid"] = "ZodVoid";
  ZodFirstPartyTypeKind2["ZodArray"] = "ZodArray";
  ZodFirstPartyTypeKind2["ZodObject"] = "ZodObject";
  ZodFirstPartyTypeKind2["ZodUnion"] = "ZodUnion";
  ZodFirstPartyTypeKind2["ZodDiscriminatedUnion"] = "ZodDiscriminatedUnion";
  ZodFirstPartyTypeKind2["ZodIntersection"] = "ZodIntersection";
  ZodFirstPartyTypeKind2["ZodTuple"] = "ZodTuple";
  ZodFirstPartyTypeKind2["ZodRecord"] = "ZodRecord";
  ZodFirstPartyTypeKind2["ZodMap"] = "ZodMap";
  ZodFirstPartyTypeKind2["ZodSet"] = "ZodSet";
  ZodFirstPartyTypeKind2["ZodFunction"] = "ZodFunction";
  ZodFirstPartyTypeKind2["ZodLazy"] = "ZodLazy";
  ZodFirstPartyTypeKind2["ZodLiteral"] = "ZodLiteral";
  ZodFirstPartyTypeKind2["ZodEnum"] = "ZodEnum";
  ZodFirstPartyTypeKind2["ZodEffects"] = "ZodEffects";
  ZodFirstPartyTypeKind2["ZodNativeEnum"] = "ZodNativeEnum";
  ZodFirstPartyTypeKind2["ZodOptional"] = "ZodOptional";
  ZodFirstPartyTypeKind2["ZodNullable"] = "ZodNullable";
  ZodFirstPartyTypeKind2["ZodDefault"] = "ZodDefault";
  ZodFirstPartyTypeKind2["ZodCatch"] = "ZodCatch";
  ZodFirstPartyTypeKind2["ZodPromise"] = "ZodPromise";
  ZodFirstPartyTypeKind2["ZodBranded"] = "ZodBranded";
  ZodFirstPartyTypeKind2["ZodPipeline"] = "ZodPipeline";
  ZodFirstPartyTypeKind2["ZodReadonly"] = "ZodReadonly";
})(ZodFirstPartyTypeKind || (ZodFirstPartyTypeKind = {}));
var instanceOfType = (cls, params = {
  message: `Input not instance of ${cls.name}`
}) => custom((data) => data instanceof cls, params);
var stringType = ZodString2.create;
var numberType = ZodNumber2.create;
var nanType = ZodNaN.create;
var bigIntType = ZodBigInt.create;
var booleanType = ZodBoolean2.create;
var dateType = ZodDate.create;
var symbolType = ZodSymbol.create;
var undefinedType = ZodUndefined.create;
var nullType = ZodNull2.create;
var anyType = ZodAny.create;
var unknownType = ZodUnknown2.create;
var neverType = ZodNever2.create;
var voidType = ZodVoid.create;
var arrayType = ZodArray2.create;
var objectType = ZodObject2.create;
var strictObjectType = ZodObject2.strictCreate;
var unionType = ZodUnion2.create;
var discriminatedUnionType = ZodDiscriminatedUnion.create;
var intersectionType = ZodIntersection2.create;
var tupleType = ZodTuple.create;
var recordType = ZodRecord2.create;
var mapType = ZodMap.create;
var setType = ZodSet.create;
var functionType = ZodFunction.create;
var lazyType = ZodLazy.create;
var literalType = ZodLiteral2.create;
var enumType = ZodEnum2.create;
var nativeEnumType = ZodNativeEnum.create;
var promiseType = ZodPromise.create;
var effectsType = ZodEffects.create;
var optionalType = ZodOptional2.create;
var nullableType = ZodNullable2.create;
var preprocessType = ZodEffects.createWithPreprocess;
var pipelineType = ZodPipeline.create;
var ostring = () => stringType().optional();
var onumber = () => numberType().optional();
var oboolean = () => booleanType().optional();
var coerce = {
  string: ((arg) => ZodString2.create({ ...arg, coerce: true })),
  number: ((arg) => ZodNumber2.create({ ...arg, coerce: true })),
  boolean: ((arg) => ZodBoolean2.create({
    ...arg,
    coerce: true
  })),
  bigint: ((arg) => ZodBigInt.create({ ...arg, coerce: true })),
  date: ((arg) => ZodDate.create({ ...arg, coerce: true }))
};
var NEVER2 = INVALID;

// src/pi-rpc/mcp-injection.ts
var PI_ACP_MCP_DESCRIPTOR_ENV = "PI_ACP_MCP_DESCRIPTOR";

// src/pi-rpc/environment.ts
function getPiChildEnv() {
  const env = { ...process.env };
  const excluded = /* @__PURE__ */ new Set(["HC_TERMINAL_ID", "HC_TERMINAL_SOCKET", "HC_SOCKET", "HERDR_ENV", PI_ACP_MCP_DESCRIPTOR_ENV]);
  for (const key of Object.keys(env)) {
    if (excluded.has(key.toUpperCase())) delete env[key];
  }
  return env;
}

// src/pi-rpc/version.ts
var import_cross_spawn = __toESM(require_cross_spawn(), 1);
var MIN_PI_VERSION_FOR_MCP_INJECTION = "1.8.0";
var PI_VERSION_DEFAULT_TIMEOUT_MS = 15e3;
var PI_VERSION_KILL_TIMEOUT_MS = 2e3;
var PI_VERSION_MAX_OUTPUT_BYTES = 64 * 1024;
var PI_ACP_VERSION_TIMEOUT_ENV = "PI_ACP_VERSION_TIMEOUT_MS";
var PI_ACP_MCP_STRICT_ENV = "PI_ACP_MCP_STRICT";
function versionTimeoutMs() {
  const raw = process.env[PI_ACP_VERSION_TIMEOUT_ENV];
  if (!raw) return PI_VERSION_DEFAULT_TIMEOUT_MS;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : PI_VERSION_DEFAULT_TIMEOUT_MS;
}
function mcpStrictMode() {
  const raw = process.env[PI_ACP_MCP_STRICT_ENV];
  return raw === "1" || raw?.toLowerCase() === "true";
}
function compareVersion(a, b) {
  const pa = a.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const pb = b.split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}
var liveVersionProbes = /* @__PURE__ */ new Set();
process.once("exit", () => {
  for (const cleanup of liveVersionProbes) cleanup();
});
function killVersionProbeTree(child) {
  const killChild = () => {
    try {
      child.kill("SIGKILL");
    } catch {
    }
  };
  if (!child.pid) {
    killChild();
    return;
  }
  if (process.platform === "win32") {
    try {
      const killer = (0, import_cross_spawn.default)("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
        timeout: PI_VERSION_KILL_TIMEOUT_MS,
        killSignal: "SIGKILL"
      });
      killer.on("error", killChild);
      killer.on("exit", (code) => {
        if (code !== 0) killChild();
      });
    } catch {
      killChild();
    }
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    killChild();
  }
}
function probePiVersion(cmd, cwd) {
  return new Promise((resolve8, reject) => {
    const launcher = resolveWindowsLauncher(cmd, cwd);
    const child = (0, import_cross_spawn.default)(launcher?.command ?? cmd, [...launcher?.args ?? [], "--version"], {
      cwd,
      windowsHide: true,
      env: getPiChildEnv(),
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32"
    });
    const cleanup = () => killVersionProbeTree(child);
    liveVersionProbes.add(cleanup);
    let stdout = "";
    let stderr = "";
    let outputBytes = 0;
    let settled = false;
    const timer = setTimeout(() => fail(new Error("version probe timed out")), versionTimeoutMs());
    const fail = (error2) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      child.stdout?.destroy();
      child.stderr?.destroy();
      reject(error2);
    };
    const capture = (chunk, stream2) => {
      if (settled) return;
      outputBytes += chunk.length;
      if (outputBytes > PI_VERSION_MAX_OUTPUT_BYTES) {
        fail(new Error("version probe output exceeded limit"));
        return;
      }
      if (stream2 === "stdout") stdout += chunk.toString();
      else stderr += chunk.toString();
    };
    child.stdout?.on("data", (chunk) => capture(chunk, "stdout"));
    child.stderr?.on("data", (chunk) => capture(chunk, "stderr"));
    child.on("error", () => fail(new Error("version probe could not start")));
    child.on("close", (code) => {
      liveVersionProbes.delete(cleanup);
      if (settled) return;
      if (code !== 0) {
        fail(new Error("version probe exited unsuccessfully"));
        return;
      }
      const raw = stdout.trim() || stderr.trim();
      const version2 = raw.replace(/^v/i, "").split(/[\s-]/)[0] ?? "";
      if (!/^\d+\.\d+\.\d+$/.test(version2)) {
        fail(new Error("version probe returned an invalid version"));
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve8(version2);
    });
  });
}
var versionCache = /* @__PURE__ */ new Map();
var versionInFlight = /* @__PURE__ */ new Map();
function probeKey(cmd, cwd) {
  const launcher = resolveWindowsLauncher(cmd, cwd);
  return JSON.stringify([launcher?.command ?? cmd, launcher?.args ?? []]);
}
function cachedPiVersion(cmd, cwd) {
  const key = probeKey(cmd, cwd);
  const cached2 = versionCache.get(key);
  if (cached2 !== void 0) return Promise.resolve(cached2);
  const inFlight = versionInFlight.get(key);
  if (inFlight) return inFlight;
  const probe = probePiVersion(cmd, cwd).then((version2) => {
    versionCache.set(key, version2);
    return version2;
  }).finally(() => {
    versionInFlight.delete(key);
  });
  versionInFlight.set(key, probe);
  return probe;
}
async function probeMcpInjectionSupport(cmd, cwd) {
  let version2;
  try {
    version2 = await cachedPiVersion(cmd, cwd);
  } catch (error2) {
    const reason = error2 instanceof Error ? error2.message : "version probe failed";
    if (mcpStrictMode()) {
      throw new PiRpcSpawnError(
        `Could not verify pi version for MCP injection: ${reason}. Unset ${PI_ACP_MCP_STRICT_ENV} to skip client MCP servers instead.`
      );
    }
    return { injectable: false, reason };
  }
  if (compareVersion(version2, MIN_PI_VERSION_FOR_MCP_INJECTION) < 0) {
    throw new PiRpcSpawnError(
      `pi v${version2} does not support MCP injection: forwarding client MCP servers requires pi >= ${MIN_PI_VERSION_FOR_MCP_INJECTION}. Update pi (\`npm install -g @earendil-works/pi-coding-agent\`) or disable client MCP servers in your ACP client.`
    );
  }
  return { injectable: true, version: version2 };
}

// src/pi-rpc/process.ts
import { fileURLToPath } from "node:url";
var PiRpcSpawnError = class extends Error {
  /** Underlying spawn error code, e.g. ENOENT, EACCES */
  code;
  constructor(message, opts) {
    super(message);
    this.name = "PiRpcSpawnError";
    this.code = opts?.code;
    this.cause = opts?.cause;
  }
};
var ESC = String.fromCharCode(27);
var CSI = String.fromCharCode(155);
var ANSI_ESCAPE_REGEX = new RegExp(
  `[${ESC}${CSI}][[\\]()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]`,
  "g"
);
function stripAnsi(s) {
  return s.replace(ANSI_ESCAPE_REGEX, "");
}
var rpcEventSchema = external_exports.object({ type: external_exports.string().min(1) }).passthrough();
var rpcResponseSchema = external_exports.object({
  type: external_exports.literal("response"),
  id: external_exports.string().optional(),
  command: external_exports.string(),
  success: external_exports.boolean(),
  data: external_exports.unknown().optional(),
  error: external_exports.string().optional()
});
var promptResultSchema = external_exports.object({ disposition: external_exports.enum(["handled", "started", "queued"]).optional() });
var STARTUP_EVENT_MAX_COUNT = 1024;
var STARTUP_EVENT_MAX_BYTES = 4 * 1024 * 1024;
var SESSION_STATS_TIMEOUT_MS = 1e3;
function resolveBootstrapPath() {
  const candidates = [
    fileURLToPath(new URL("./mcp-bootstrap.mjs", import.meta.url)),
    fileURLToPath(new URL("../acp/mcp-bootstrap.ts", import.meta.url))
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}
var PiRpcProcess = class _PiRpcProcess {
  // Include children still handshaking: they do not belong to a registered session yet.
  static children = /* @__PURE__ */ new Set();
  static shuttingDown = false;
  static async shutdownChildren() {
    this.shuttingDown = true;
    await Promise.all(Array.from(this.children, (child) => new Promise((resolve8) => {
      const deadline = setTimeout(() => child.kill("SIGKILL"), 2e3);
      child.once("close", () => {
        clearTimeout(deadline);
        resolve8();
      });
      if (!child.killed) child.kill("SIGTERM");
    })));
  }
  child;
  pending = /* @__PURE__ */ new Map();
  eventHandlers = [];
  preludeLines = [];
  mcpInjection;
  startupEvents = [];
  startupEventBytes = 0;
  terminalError;
  constructor(child, mcpInjection) {
    this.child = child;
    this.mcpInjection = mcpInjection;
    child.stdin.on?.("error", () => {
    });
    const onLine = (line) => {
      if (!line.trim()) return;
      line = mcpInjection?.redact?.(line) ?? line;
      if (this.terminalError) return;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        const cleaned = stripAnsi(String(line)).trimEnd();
        if (cleaned) this.preludeLines.push(cleaned);
        return;
      }
      const event = rpcEventSchema.safeParse(msg);
      if (!event.success) return;
      if (event.data.type === "response") {
        const id = typeof event.data.id === "string" ? event.data.id : void 0;
        if (id !== void 0) {
          const response = rpcResponseSchema.safeParse(msg);
          if (response.success) this.pending.get(id)?.resolve(response.data);
          else this.pending.get(id)?.reject(new Error("pi returned an invalid RPC response"));
        }
        return;
      }
      if (this.startupEvents !== null) {
        this.startupEventBytes += Buffer.byteLength(line, "utf8");
        if (this.startupEvents.length >= STARTUP_EVENT_MAX_COUNT || this.startupEventBytes > STARTUP_EVENT_MAX_BYTES) {
          this.fail(new Error("pi startup event buffer exceeded limit (1024 events / 4 MiB); refusing to drop events"));
          this.dispose("SIGKILL");
          return;
        }
        this.startupEvents.push(event.data);
        return;
      }
      for (const h of this.eventHandlers) h(event.data);
    };
    let stdoutRest = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdoutRest += chunk;
      let newline2;
      while ((newline2 = stdoutRest.indexOf("\n")) !== -1) {
        const line = stdoutRest.slice(0, newline2).replace(/\r$/, "");
        stdoutRest = stdoutRest.slice(newline2 + 1);
        onLine(line);
      }
    });
    child.on("exit", (code, signal) => {
      this.fail(new Error(`pi process exited (code=${code}, signal=${signal})`));
    });
    child.on("error", (err) => this.fail(err));
  }
  static async spawn(params) {
    const cmd = getPiCommand(params.piCommand);
    let mcpInjection = params.mcpInjection?.descriptorPath ? params.mcpInjection : null;
    let mcpBootstrapPath = null;
    if (mcpInjection) {
      let probe;
      try {
        probe = await probeMcpInjectionSupport(cmd, params.cwd);
      } catch (error2) {
        mcpInjection.cleanup();
        throw error2;
      }
      if (probe.injectable) {
        mcpBootstrapPath = resolveBootstrapPath();
        if (!mcpBootstrapPath) {
          const reason = "bundled pi extension not found next to the tachikoma-acp install";
          mcpInjection.degraded = true;
          mcpInjection.warnings.push(reason);
          console.warn(`[pi-acp] MCP injection: ${reason}; skipping client MCP servers`);
        }
      } else {
        const reason = `version probe failed (${probe.reason})`;
        mcpInjection.degraded = true;
        mcpInjection.warnings.push(`skipped ${mcpInjection.serverNames.length} client MCP server(s): ${reason}`);
        console.warn(`[pi-acp] MCP injection: ${probe.reason}; skipping client MCP servers`);
      }
      if (!mcpBootstrapPath) {
        mcpInjection.cleanup();
        mcpInjection = null;
      }
    }
    const args = ["--mode", "rpc", "--no-themes"];
    if (mcpBootstrapPath) args.push("-e", mcpBootstrapPath);
    if (params.sessionPath) args.push("--session", params.sessionPath);
    if (params.forkSessionPath) args.push("--fork", params.forkSessionPath);
    const childEnv = getPiChildEnv();
    if (mcpInjection?.descriptorPath) childEnv[PI_ACP_MCP_DESCRIPTOR_ENV] = mcpInjection.descriptorPath;
    const launcher = resolveWindowsLauncher(cmd, params.cwd);
    const command = launcher?.command ?? cmd;
    const start = shouldUseShellForPiCommand(command) ? import_cross_spawn2.default : spawn;
    if (this.shuttingDown) {
      mcpInjection?.cleanup();
      throw new PiRpcSpawnError("ACP service is shutting down");
    }
    mcpInjection?.signal?.throwIfAborted();
    const child = start(command, [...launcher?.args ?? [], ...args], {
      cwd: params.cwd,
      stdio: "pipe",
      windowsHide: true,
      env: childEnv
    });
    this.children.add(child);
    child.once("close", () => this.children.delete(child));
    try {
      await new Promise((resolve8, reject) => {
        const onSpawn = () => {
          cleanup();
          resolve8();
        };
        const onError = (err) => {
          cleanup();
          reject(err);
        };
        const cleanup = () => {
          child.off("spawn", onSpawn);
          child.off("error", onError);
        };
        child.once("spawn", onSpawn);
        child.once("error", onError);
      });
    } catch (e) {
      mcpInjection?.cleanup();
      const code = typeof e?.code === "string" ? e.code : void 0;
      if (code === "ENOENT") {
        throw new PiRpcSpawnError(
          `Could not start pi: executable not found (command: ${cmd}). Pi needs to be installed before it can run in ACP clients. Install it via \`npm install -g @earendil-works/pi-coding-agent\` or ensure \`pi\` is on your PATH. Then try again.`,
          { code, cause: e }
        );
      }
      if (code === "EACCES") {
        throw new PiRpcSpawnError(`Could not start pi: permission denied (command: ${cmd}).`, { code, cause: e });
      }
      throw new PiRpcSpawnError(`Could not start pi (command: ${cmd}).`, { code, cause: e });
    }
    let stderrRest = "";
    child.stderr.on("data", (chunk) => {
      const text3 = stderrRest + chunk.toString();
      const lines = text3.split("\n");
      stderrRest = lines.pop() ?? "";
      for (const line of lines) {
        if (line.trim()) process.stderr.write(`[pi] ${mcpInjection?.redact?.(line) ?? line}
`);
      }
    });
    const proc = new _PiRpcProcess(child, mcpInjection);
    const stop = () => {
      if (!proc.terminalError) proc.dispose();
    };
    const signal = mcpInjection?.signal;
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
    try {
      const state = await proc.getState(3e4);
      const sessionFile = typeof state?.sessionFile === "string" ? state.sessionFile : null;
      if (sessionFile) {
        const { mkdirSync: mkdirSync2 } = await import("node:fs");
        const { dirname: dirname7 } = await import("node:path");
        mkdirSync2(dirname7(sessionFile), { recursive: true });
      }
    } catch (error2) {
      if (error2 instanceof Error && "code" in error2 && error2.code === "ETIMEDOUT") {
        proc.dispose();
        throw new PiRpcSpawnError(
          "Pi RPC did not become ready within 30 seconds. If a pi extension blocks startup, defer that work until a command or tool runs and try again.",
          { code: "ETIMEDOUT", cause: error2 }
        );
      }
    }
    if (proc.terminalError) throw proc.terminalError;
    return proc;
  }
  /**
   * The first subscriber synchronously receives the events emitted before it attached,
   * in wire order; later subscribers receive live events only. Until the first
   * subscription, exceeding 1024 buffered events or 4 MiB kills the process rather
   * than dropping events (a dropped permission request would deadlock the session).
   */
  onEvent(handler) {
    if (this.terminalError) throw this.terminalError;
    this.eventHandlers.push(handler);
    const startupEvents = this.startupEvents;
    this.startupEvents = null;
    this.startupEventBytes = 0;
    if (startupEvents) {
      for (const event of startupEvents) handler(event);
    }
    return () => {
      this.eventHandlers = this.eventHandlers.filter((h) => h !== handler);
    };
  }
  dispose(signal = "SIGTERM") {
    this.fail(new Error("pi process disposed"));
    if (this.child.killed) return;
    try {
      this.child.kill(signal);
    } catch {
    }
  }
  /**
   * Human-readable stdout lines emitted before RPC NDJSON begins (e.g. Context/Skills/Extensions info).
   * Themes are typically noisy/less useful for ACP, so callers can filter as needed.
   */
  consumePreludeLines() {
    const lines = this.preludeLines.splice(0, this.preludeLines.length);
    return lines;
  }
  async prompt(message, images = [], timeoutMs, onDisposition) {
    let disposition;
    await this.request(
      { type: "prompt", message, images },
      {
        timeoutMs,
        onResponse: (res) => {
          if (!res.success) throw new Error(`pi prompt failed: ${res.error ?? JSON.stringify(res.data)}`);
          if (res.data !== void 0) {
            const result = promptResultSchema.safeParse(res.data);
            if (!result.success) throw new Error("pi prompt returned invalid disposition");
            disposition = result.data.disposition;
          }
          onDisposition?.(disposition);
        }
      }
    );
    return disposition;
  }
  async abort() {
    await this.send({ type: "abort" });
  }
  async getState(timeoutMs) {
    return this.send({ type: "get_state" }, { timeoutMs });
  }
  async getAvailableModels() {
    return this.send({ type: "get_available_models" });
  }
  async setModel(provider, modelId) {
    return this.send({ type: "set_model", provider, modelId });
  }
  async getAvailableThinkingLevels() {
    const data = await this.send({ type: "get_available_thinking_levels" });
    const levels = data && typeof data === "object" && "levels" in data ? data.levels : void 0;
    if (!Array.isArray(levels) || levels.length === 0 || !levels.every((level) => typeof level === "string" && level.length > 0)) {
      throw new Error("pi get_available_thinking_levels returned invalid levels");
    }
    return levels;
  }
  async setThinkingLevel(level) {
    await this.send({ type: "set_thinking_level", level });
  }
  async setFollowUpMode(mode) {
    await this.send({ type: "set_follow_up_mode", mode });
  }
  async setSteeringMode(mode) {
    await this.send({ type: "set_steering_mode", mode });
  }
  async compact(customInstructions) {
    return this.send({ type: "compact", customInstructions });
  }
  async setAutoCompaction(enabled) {
    await this.send({ type: "set_auto_compaction", enabled });
  }
  async getSessionStats(timeoutMs) {
    return await this.send({ type: "get_session_stats" }, { timeoutMs }) ?? {};
  }
  async setSessionName(name) {
    await this.send({ type: "set_session_name", name });
  }
  async exportHtml(outputPath) {
    const data = await this.send({ type: "export_html", outputPath });
    return { path: String(data?.path ?? "") };
  }
  async switchSession(sessionPath) {
    await this.send({ type: "switch_session", sessionPath });
  }
  async getMessages() {
    return this.send({ type: "get_messages" });
  }
  async getCommands() {
    return this.send({ type: "get_commands" });
  }
  async sendExtensionUiResponse(response) {
    await this.writeLine(`${JSON.stringify({ type: "extension_ui_response", ...response })}
`);
  }
  /** Successful requests resolve to their `data` payload; failures throw the standard `pi <command> failed` error. */
  async send(cmd, opts) {
    const res = await this.request(cmd, opts);
    if (!res.success) throw new Error(`pi ${cmd.type} failed: ${res.error ?? JSON.stringify(res.data)}`);
    return res.data;
  }
  request(cmd, opts) {
    if (this.terminalError) return Promise.reject(this.terminalError);
    const id = crypto.randomUUID();
    const withId = { ...cmd, id };
    const timeoutMs = opts?.timeoutMs;
    const line = `${JSON.stringify(withId)}
`;
    return new Promise((resolve8, reject) => {
      let timer;
      const drop = () => {
        if (timer !== void 0) {
          clearTimeout(timer);
          timer = void 0;
        }
        return this.pending.delete(id);
      };
      this.pending.set(id, {
        resolve: (res) => {
          if (!drop()) return;
          try {
            opts?.onResponse?.(res);
            resolve8(res);
          } catch (error2) {
            reject(error2);
          }
        },
        reject: (error2) => {
          drop();
          reject(error2);
        }
      });
      if (timeoutMs !== void 0) {
        timer = setTimeout(() => {
          timer = void 0;
          if (!this.pending.delete(id)) return;
          reject(Object.assign(new Error(`pi ${cmd.type} timed out after ${timeoutMs}ms`), { code: "ETIMEDOUT" }));
        }, timeoutMs);
        timer.unref?.();
      }
      void this.writeLine(line).catch((error2) => {
        if (!drop()) return;
        reject(error2);
      });
    });
  }
  writeLine(line) {
    if (this.terminalError) return Promise.reject(this.terminalError);
    return new Promise((resolve8, reject) => {
      try {
        this.child.stdin.write(line, (error2) => {
          if (error2) {
            const code = error2.code;
            this.fail(new Error(`pi process exited (stdin write failed: ${code ?? error2.message})`));
            reject(this.terminalError ?? error2);
            return;
          }
          resolve8();
        });
      } catch (error2) {
        reject(error2);
      }
    });
  }
  /**
   * Latch the first terminal failure, reject everything pending, and make every
   * later request fail fast instead of writing to a dead child. Event handlers
   * are notified once so upper layers can surface the failure to the client.
   */
  fail(error2) {
    const firstFailure = !this.terminalError;
    this.terminalError ??= error2;
    this.startupEvents = null;
    this.startupEventBytes = 0;
    for (const [, pending] of this.pending) pending.reject(this.terminalError);
    this.pending.clear();
    if (firstFailure) {
      this.mcpInjection?.cleanup();
      for (const handler of this.eventHandlers)
        handler({ type: "pi_acp_process_error", message: this.terminalError.message });
    }
  }
};

// src/pi-rpc/views.ts
function record2(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
}
function piStateSessionId(state) {
  const v = record2(state).sessionId;
  return typeof v === "string" ? v : null;
}
function piStateSessionFile(state) {
  const v = record2(state).sessionFile;
  return typeof v === "string" ? v : null;
}
function piStateMessageCount(state) {
  const v = record2(state).messageCount;
  return typeof v === "number" ? v : 0;
}
function piStateAutoCompactionEnabled(state) {
  return Boolean(record2(state).autoCompactionEnabled);
}
function piStateDeliveryMode(state, key) {
  return String(record2(state)[key] ?? "");
}
function piMessagesList(data) {
  const messages = record2(data).messages;
  return Array.isArray(messages) ? messages : [];
}
function piModelsList(data) {
  const models = record2(data).models;
  return Array.isArray(models) ? models : [];
}

// src/acp/core/mcp-descriptor.ts
import { randomUUID } from "node:crypto";
import { closeSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
var descriptorCleanups = /* @__PURE__ */ new Set();
process.once("exit", () => {
  for (const cleanup of descriptorCleanups) cleanup();
});
function pairsToMap(pairs) {
  const map = {};
  if (!Array.isArray(pairs)) return map;
  for (const pair of pairs) {
    if (typeof pair?.name === "string" && typeof pair?.value === "string") {
      map[pair.name] = pair.value.replace(/\$/g, () => "$$").replace(/^!/, () => "$!");
    }
  }
  return map;
}
function buildMcpDescriptor(servers, binding) {
  const entries = {};
  const warnings = [];
  for (const server2 of servers ?? []) {
    const name = typeof server2?.name === "string" ? server2.name : "";
    if (!name) {
      warnings.push("skipped an MCP server entry without a name");
      continue;
    }
    if (entries[name]) {
      warnings.push(`skipped duplicate MCP server "${name}"`);
      continue;
    }
    if ("type" in server2) {
      if (server2.type === "http") {
        if (typeof server2.url !== "string" || !server2.url) {
          warnings.push(`skipped MCP server "${name}": missing URL`);
          continue;
        }
        entries[name] = { url: server2.url, headers: pairsToMap(server2.headers) };
        continue;
      }
      const endpoint = server2.type === "acp" && binding?.endpoints.get(name);
      if (endpoint) {
        entries[name] = { url: endpoint.url, headers: pairsToMap(endpoint.headers), protocol: "2026-07-28" };
        continue;
      }
      warnings.push(`skipped MCP server "${name}": transport "${String(server2.type)}" is not supported`);
      continue;
    }
    const stdio = server2;
    if (typeof stdio.command !== "string" || !stdio.command) {
      warnings.push(`skipped MCP server "${name}": missing command`);
      continue;
    }
    entries[name] = {
      command: stdio.command,
      args: [...stdio.args ?? []],
      env: pairsToMap(stdio.env)
    };
  }
  const descriptor = Object.keys(entries).length ? { mcpServers: entries } : null;
  return { descriptor, warnings };
}
function validateMcpServers(servers = []) {
  const acp = [];
  const namespace = (name) => name.replaceAll("-", "_");
  const counts = /* @__PURE__ */ new Map();
  for (const { name } of servers) {
    if (typeof name !== "string") continue;
    const key = namespace(name);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const server2 of servers) {
    if (!("type" in server2) || server2.type !== "acp") continue;
    const { name, serverId } = server2;
    if (typeof name !== "string" || !/^[A-Za-z0-9_-]+$/.test(name) || name in Object.prototype || counts.get(namespace(name)) !== 1 || typeof serverId !== "string" || !serverId.trim()) {
      throw AgentError.invalidParams("ACP MCP servers require a unique Pi server name and nonempty serverId");
    }
    acp.push({ type: "acp", name, serverId });
  }
  return acp;
}
async function prepareSessionMcp(servers, bind) {
  const acp = validateMcpServers(servers);
  if (!acp.length) return prepareMcpInjection(servers);
  if (!bind) throw AgentError.invalidParams("No ACP MCP connection");
  const binding = await bind(acp);
  try {
    binding.signal.throwIfAborted();
    return prepareMcpInjection(servers, binding);
  } catch (error2) {
    binding.revoke();
    throw error2;
  }
}
function prepareMcpInjection(servers, binding) {
  const { descriptor, warnings } = buildMcpDescriptor(servers ?? [], binding);
  const serverNames = Object.keys(descriptor?.mcpServers ?? {});
  for (const warning of warnings) console.warn(`[pi-acp] MCP injection: ${warning}`);
  if (!descriptor) {
    binding?.revoke();
    return { descriptorPath: null, serverNames: [], warnings, cleanup: () => {
    } };
  }
  const descriptorPath = join(tmpdir(), `pi-acp-mcp-${randomUUID()}.json`);
  let created = false;
  const cleanup = () => {
    binding?.signal.removeEventListener("abort", cleanup);
    binding?.revoke();
    if (!created) return;
    try {
      unlinkSync(descriptorPath);
      created = false;
      descriptorCleanups.delete(cleanup);
    } catch (error2) {
      if (error2 instanceof Error && "code" in error2 && error2.code === "ENOENT") {
        created = false;
        descriptorCleanups.delete(cleanup);
      }
    }
  };
  try {
    const fd = openSync(descriptorPath, "wx", 384);
    created = true;
    descriptorCleanups.add(cleanup);
    try {
      writeFileSync(fd, JSON.stringify(descriptor));
    } finally {
      closeSync(fd);
    }
  } catch (error2) {
    cleanup();
    const code = error2 instanceof Error && "code" in error2 ? String(error2.code) : "unknown error";
    const warning = `could not write MCP descriptor (${code}); continuing without client MCP servers`;
    warnings.push(warning);
    console.warn(`[pi-acp] MCP injection: ${warning}`);
    return { descriptorPath: null, serverNames: [], warnings, cleanup };
  }
  if (!binding) return { descriptorPath, serverNames, warnings, cleanup };
  binding.signal.addEventListener("abort", cleanup, { once: true });
  const sensitive = [...binding.endpoints.values()].flatMap(({ url: url2, headers }) => [url2, ...headers.map((header) => header.value.replace(/^Bearer /, ""))]);
  const redact = (line) => sensitive.reduce((text3, value) => text3.replaceAll(value, "[redacted]"), line);
  return { descriptorPath, serverNames, warnings, cleanup, signal: binding.signal, redact };
}

// src/acp/core/session-store.ts
import { randomUUID as randomUUID2 } from "node:crypto";
import { closeSync as closeSync2, mkdirSync, openSync as openSync2, readFileSync as readFileSync2, renameSync, statSync as statSync2, unlinkSync as unlinkSync2, writeFileSync as writeFileSync2 } from "node:fs";
import { dirname as dirname2, join as join3 } from "node:path";

// src/acp/core/paths.ts
import { homedir } from "node:os";
import { join as join2 } from "node:path";
function getPiAgentDir() {
  const dir = process.env.PI_CODING_AGENT_DIR;
  if (!dir) return join2(homedir(), ".pi", "agent");
  if (dir === "~") return homedir();
  return dir.startsWith("~/") || process.platform === "win32" && dir.startsWith("~\\") ? join2(homedir(), dir.slice(2)) : dir;
}
function getPiAcpDir() {
  return join2(getPiAgentDir(), "acp");
}
function getPiAcpSessionMapPath() {
  return join2(getPiAcpDir(), "session-map.json");
}

// src/acp/core/session-store.ts
var LOCK_TIMEOUT_MS = 5e3;
var LOCK_STALE_MS = 1e4;
var LOCK_RETRY_MS = 10;
var sleepBuffer = new Int32Array(new SharedArrayBuffer(4));
function ensureParentDir(path) {
  mkdirSync(dirname2(path), { recursive: true });
}
function loadFile(path) {
  try {
    const raw = readFileSync2(path, "utf-8");
    const parsed = JSON.parse(raw);
    if (parsed?.version !== 1 || typeof parsed.sessions !== "object" || !parsed.sessions) {
      return { version: 1, sessions: {} };
    }
    return parsed;
  } catch {
    return { version: 1, sessions: {} };
  }
}
function withFileLock(path, fn) {
  ensureParentDir(path);
  const lockPath = `${path}.lock`;
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (; ; ) {
    try {
      const fd = openSync2(lockPath, "wx");
      closeSync2(fd);
      break;
    } catch (error2) {
      if (error2.code !== "EEXIST") throw error2;
      try {
        if (Date.now() - statSync2(lockPath).mtimeMs > LOCK_STALE_MS) {
          unlinkSync2(lockPath);
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for session map lock: ${lockPath}`);
      Atomics.wait(sleepBuffer, 0, 0, LOCK_RETRY_MS);
    }
  }
  try {
    return fn();
  } finally {
    try {
      unlinkSync2(lockPath);
    } catch {
    }
  }
}
function writeJsonAtomic(path, data) {
  ensureParentDir(path);
  const tmp = join3(dirname2(path), `.${process.pid}-${randomUUID2()}.tmp`);
  try {
    writeFileSync2(tmp, JSON.stringify(data, null, 2) + "\n", "utf-8");
    renameSync(tmp, path);
  } catch (error2) {
    try {
      unlinkSync2(tmp);
    } catch {
    }
    throw error2;
  }
}
var SessionStore = class {
  path;
  constructor(path = getPiAcpSessionMapPath()) {
    this.path = path;
  }
  get(sessionId) {
    const db = loadFile(this.path);
    return db.sessions[sessionId] ?? null;
  }
  upsert(entry) {
    withFileLock(this.path, () => {
      const db = loadFile(this.path);
      db.sessions[entry.sessionId] = {
        sessionId: entry.sessionId,
        cwd: entry.cwd,
        sessionFile: entry.sessionFile,
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      writeJsonAtomic(this.path, db);
    });
  }
  delete(sessionId) {
    withFileLock(this.path, () => {
      const db = loadFile(this.path);
      if (!db.sessions[sessionId]) return;
      delete db.sessions[sessionId];
      writeJsonAtomic(this.path, db);
    });
  }
};

// src/acp/core/session.ts
import { randomUUID as randomUUID6 } from "node:crypto";

// src/acp/core/auth-required.ts
function maybeAuthRequiredError(err, capabilities2) {
  const msg = String(err?.message ?? err ?? "");
  const s = msg.toLowerCase();
  const patterns = [
    "api key",
    "apikey",
    "missing key",
    "no key",
    "not configured",
    "unauthorized",
    "authentication",
    "permission denied",
    "forbidden",
    "401",
    "403"
  ];
  const hit = patterns.some((p) => s.includes(p));
  if (!hit) return null;
  return AgentError.authRequired(
    {
      authMethods: getAuthMethods({
        supportsTerminalAuthMeta: capabilities2?._meta?.["terminal-auth"] === true
      })
    },
    "Configure an API key or log in with an OAuth provider."
  );
}

// src/acp/core/slash-commands.ts
import { existsSync as existsSync2, readdirSync, readFileSync as readFileSync3 } from "node:fs";
import { join as join4, resolve as resolve2 } from "node:path";
function parseFrontmatter(content) {
  const frontmatter = {};
  if (!content.startsWith("---")) return { frontmatter, content };
  const endIndex = content.indexOf("\n---", 3);
  if (endIndex === -1) return { frontmatter, content };
  const frontmatterBlock = content.slice(4, endIndex);
  const remaining = content.slice(endIndex + 4).trim();
  for (const line of frontmatterBlock.split("\n")) {
    const match = line.match(/^(\w+):\s*(.*)$/);
    if (match) frontmatter[match[1]] = match[2].trim();
  }
  return { frontmatter, content: remaining };
}
function loadCommandsFromDir(dir, source, subdir = "") {
  const commands = [];
  if (!existsSync2(dir)) return commands;
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join4(dir, entry.name);
      if (entry.isDirectory()) {
        const newSubdir = subdir ? `${subdir}:${entry.name}` : entry.name;
        commands.push(...loadCommandsFromDir(fullPath, source, newSubdir));
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
      try {
        const rawContent = readFileSync3(fullPath, "utf-8");
        const { frontmatter, content } = parseFrontmatter(rawContent);
        const name = entry.name.slice(0, -3);
        const sourceStr = source === "user" ? subdir ? `(user:${subdir})` : "(user)" : subdir ? `(project:${subdir})` : "(project)";
        let description = frontmatter.description || "";
        if (!description) {
          const firstLine = content.split("\n").find((l) => l.trim());
          if (firstLine) {
            description = firstLine.slice(0, 60);
            if (firstLine.length > 60) description += "...";
          }
        }
        description = description ? `${description} ${sourceStr}` : sourceStr;
        commands.push({
          name,
          description,
          content,
          source: sourceStr
        });
      } catch {
      }
    }
  } catch {
  }
  return commands;
}
function loadSlashCommands(cwd) {
  const commands = [];
  const userDir = join4(getPiAgentDir(), "prompts");
  const projectDir = resolve2(cwd, ".pi", "prompts");
  commands.push(...loadCommandsFromDir(userDir, "user"));
  commands.push(...loadCommandsFromDir(projectDir, "project"));
  return commands;
}
function toAvailableCommands(fileCommands) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const c of fileCommands) {
    if (seen.has(c.name)) continue;
    seen.add(c.name);
    out.push({
      name: c.name,
      description: c.description
      // input: omitted for now (pi commands don't specify this)
    });
  }
  return out;
}
function parseCommandArgs(argsString) {
  const args = [];
  let current = "";
  let inQuote = null;
  for (let i = 0; i < argsString.length; i++) {
    const ch = argsString[i];
    if (inQuote) {
      if (ch === inQuote) inQuote = null;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
    } else if (ch === " " || ch === "	") {
      if (current) {
        args.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current) args.push(current);
  return args;
}
function substituteArgs(content, args) {
  let result = content;
  result = result.replace(/\$@/g, args.join(" "));
  result = result.replace(/\$(\d+)/g, (_m, num) => {
    const idx = Number.parseInt(String(num), 10) - 1;
    return args[idx] ?? "";
  });
  return result;
}
function expandSlashCommand(text3, fileCommands) {
  if (!text3.startsWith("/")) return text3;
  const spaceIndex = text3.indexOf(" ");
  const commandName = spaceIndex === -1 ? text3.slice(1) : text3.slice(1, spaceIndex);
  const argsString = spaceIndex === -1 ? "" : text3.slice(spaceIndex + 1);
  const cmd = fileCommands.find((c) => c.name === commandName);
  if (!cmd) return text3;
  const args = parseCommandArgs(argsString);
  return substituteArgs(cmd.content, args);
}

// src/acp/core/translate/pi-tools.ts
var zAnnotations3 = external_exports.object({
  audience: external_exports.array(external_exports.enum(["user", "assistant"])).nullable().optional(),
  lastModified: external_exports.string().nullable().optional(),
  priority: external_exports.number().min(0).max(1).nullable().optional()
}).passthrough().nullable().optional();
var zMeta = external_exports.record(external_exports.unknown()).nullable().optional();
var zResourceContents = external_exports.union([
  external_exports.object({ uri: external_exports.string(), text: external_exports.string(), mimeType: external_exports.string().nullable().optional() }).passthrough(),
  external_exports.object({ uri: external_exports.string(), blob: external_exports.string(), mimeType: external_exports.string().nullable().optional() }).passthrough()
]);
var zContentBlock3 = external_exports.discriminatedUnion("type", [
  external_exports.object({ type: external_exports.literal("text"), text: external_exports.string(), annotations: zAnnotations3, _meta: zMeta }).passthrough(),
  external_exports.object({
    type: external_exports.literal("image"),
    data: external_exports.string(),
    mimeType: external_exports.string(),
    annotations: zAnnotations3,
    _meta: zMeta
  }).passthrough(),
  external_exports.object({
    type: external_exports.literal("audio"),
    data: external_exports.string(),
    mimeType: external_exports.string(),
    annotations: zAnnotations3,
    _meta: zMeta
  }).passthrough(),
  external_exports.object({
    type: external_exports.literal("resource_link"),
    uri: external_exports.string(),
    name: external_exports.string(),
    title: external_exports.string().nullable().optional(),
    description: external_exports.string().nullable().optional(),
    mimeType: external_exports.string().nullable().optional(),
    annotations: zAnnotations3,
    _meta: zMeta
  }).passthrough(),
  external_exports.object({ type: external_exports.literal("resource"), resource: zResourceContents, annotations: zAnnotations3, _meta: zMeta }).passthrough()
]);
var outputSchema = external_exports.object({
  stdout: external_exports.unknown().optional(),
  stderr: external_exports.unknown().optional(),
  output: external_exports.unknown().optional(),
  exitCode: external_exports.unknown().optional(),
  code: external_exports.unknown().optional()
});
var detailsSchema = outputSchema.extend({ diff: external_exports.unknown().optional() });
var resultSchema = outputSchema.extend({
  content: external_exports.unknown().optional(),
  details: external_exports.unknown().optional(),
  text: external_exports.unknown().optional()
});
var zToolCallContent3 = external_exports.discriminatedUnion("type", [
  external_exports.object({ type: external_exports.literal("content"), content: zContentBlock3, _meta: zMeta }).passthrough(),
  external_exports.object({
    type: external_exports.literal("diff"),
    path: external_exports.string(),
    absolutePath: external_exports.string().optional(),
    oldText: external_exports.string().nullable().optional(),
    newText: external_exports.string(),
    _meta: zMeta
  }).passthrough(),
  external_exports.object({ type: external_exports.literal("terminal"), terminalId: external_exports.string(), _meta: zMeta }).passthrough()
]);
var omittedContent = "[Unsupported or malformed tool content omitted.]";
function textContent(text3) {
  return text3 ? [{ type: "content", content: { type: "text", text: text3 } }] : [];
}
function toolResultToContent(result, opts) {
  if (!result) return [];
  const parsed = resultSchema.safeParse(result);
  if (!parsed.success) return textContent(boundedFallback(result));
  const value = parsed.data;
  const details = detailsSchema.safeParse(value.details);
  const diff = details.success ? details.data.diff : void 0;
  if (typeof diff === "string" && diff.trim()) return textContent(diff);
  const output2 = details.success ? details.data : {};
  const string3 = (value2) => typeof value2 === "string" ? value2 : void 0;
  const stdout = string3(output2.stdout) ?? string3(value.stdout) ?? string3(output2.output) ?? string3(value.output);
  const stderr = string3(output2.stderr) ?? string3(value.stderr);
  const fallback = stdout?.trim() || stderr?.trim() ? toolResultToText({ ...value, details: output2, content: void 0 }) : typeof value.text === "string" ? value.text : typeof value.content === "string" ? value.content : "";
  if (Array.isArray(value.content)) {
    let hasValidBlock = false;
    const content = value.content.flatMap((block) => {
      const parsedBlock = zContentBlock3.safeParse(block);
      if (!parsedBlock.success) return textContent(omittedContent);
      hasValidBlock = true;
      const content2 = parsedBlock.data;
      if (opts?.binaryResourcesAsLinks && content2.type === "resource" && "blob" in content2.resource && !content2.resource.mimeType?.toLowerCase().startsWith("image/")) {
        const { uri, mimeType } = content2.resource;
        return [
          {
            type: "content",
            content: {
              type: "resource_link",
              uri,
              name: uri,
              ...mimeType === void 0 ? {} : { mimeType },
              ...content2.annotations === void 0 ? {} : { annotations: content2.annotations },
              ...content2._meta === void 0 ? {} : { _meta: content2._meta }
            }
          }
        ];
      }
      return [{ type: "content", content: content2 }];
    });
    return hasValidBlock || !fallback ? content : textContent(boundedText(fallback));
  }
  if (fallback) return textContent(boundedText(fallback));
  if (value.content !== void 0 && value.content !== null) return textContent(omittedContent);
  return textContent(boundedFallback(result));
}
function boundedFallback(result) {
  return boundedText(toolResultToText(result));
}
function piResultParts(result) {
  const record5 = result ?? {};
  const details = record5.details ?? {};
  const text3 = (value) => typeof value === "string" ? value : void 0;
  const number3 = (value) => typeof value === "number" ? value : void 0;
  if (Array.isArray(record5.content)) {
    const texts = record5.content.map(
      (block) => block && typeof block === "object" && "type" in block && "text" in block && block.type === "text" ? text3(block.text) : ""
    ).filter(Boolean);
    if (texts.length) return { contentText: texts.join("") };
  }
  return {
    stdout: text3(details.stdout) ?? text3(record5.stdout) ?? text3(details.output) ?? text3(record5.output),
    stderr: text3(details.stderr) ?? text3(record5.stderr),
    exitCode: number3(details.exitCode) ?? number3(record5.exitCode) ?? number3(details.code) ?? number3(record5.code),
    contentText: void 0
  };
}
function boundedText(text3) {
  const limit = 16e3;
  return text3.length > limit ? `${text3.slice(0, limit)}
[Tool result truncated.]` : text3;
}
function toolResultToText(result) {
  if (!result) return "";
  const details = result?.details;
  const diff = details?.diff;
  if (typeof diff === "string" && diff.trim()) {
    return diff;
  }
  const parts = piResultParts(result);
  if (parts.contentText !== void 0) return parts.contentText;
  const { stdout, stderr, exitCode } = parts;
  if (typeof stdout === "string" && stdout.trim() || typeof stderr === "string" && stderr.trim()) {
    const rendered = [];
    if (typeof stdout === "string" && stdout.trim()) rendered.push(stdout);
    if (typeof stderr === "string" && stderr.trim()) rendered.push(`stderr:
${stderr}`);
    if (typeof exitCode === "number") rendered.push(`exit code: ${exitCode}`);
    return rendered.join("\n\n").trimEnd();
  }
  try {
    return JSON.stringify(result, null, 2);
  } catch {
    return String(result);
  }
}

// src/acp/core/translate/custom-messages.ts
import { randomUUID as randomUUID3 } from "node:crypto";
var customPresentations = /* @__PURE__ */ new Map();
function customPresentation(customType) {
  return customPresentations.get(customType) ?? { channel: "message", label: customType };
}
function formatPiNotice(text3) {
  const normalized = text3.replace(/\r\n?/g, "\n");
  return `

${formatCustomText("pi notice", normalized)}

`;
}
function piNoticeUpdate(title, severity, noticesSupported) {
  return noticesSupported ? { type: "notice", title, severity } : {
    type: "agent_message_chunk",
    content: { type: "text", text: formatPiNotice(title) },
    _meta: { piAcp: { notify: { level: severity } } }
  };
}
function formatCustomText(label, text3) {
  const quoted = text3.split("\n").map((line) => line.trim() ? `> ${line}` : ">").join("\n");
  return `> **${label}**
>
${quoted}`;
}
function record3(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : void 0;
}
function customMessageUpdates(message) {
  const msg = record3(message);
  if (!msg || msg.role !== "custom" || msg.display === false) return [];
  const customType = typeof msg.customType === "string" && msg.customType ? msg.customType : "extension";
  const { channel, label } = customPresentation(customType);
  if (channel === "hidden") return [];
  const blocks = [];
  const pushText = (text3) => {
    const trimmed = text3.trim();
    if (!trimmed) return;
    blocks.push({ type: "text", text: formatCustomText(label, trimmed), _meta: { customType } });
  };
  if (typeof msg.content === "string") {
    pushText(msg.content);
  } else if (Array.isArray(msg.content)) {
    for (const item of msg.content) {
      const block = record3(item);
      if (block?.type === "text" && typeof block.text === "string") pushText(block.text);
      else if (block?.type === "image" && typeof block.data === "string" && typeof block.mimeType === "string") {
        blocks.push({ type: "image", data: block.data, mimeType: block.mimeType, _meta: { customType } });
      }
    }
  }
  if (blocks.length === 0) return [];
  const type = channel === "thought" ? "agent_thought_chunk" : "agent_message_chunk";
  const id = typeof msg.id === "string" && msg.id ? `pi-custom:${msg.id}` : `pi-custom:${randomUUID3()}`;
  const messageId = channel === "thought" ? `${id}:thought` : id;
  return blocks.map((content) => ({ type, messageId, content }));
}

// src/acp/core/translate/pi-messages.ts
function normalizePiMessageText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((c) => c?.type === "text" && typeof c.text === "string" ? c.text : "").filter(Boolean).join("");
}
function normalizePiAssistantText(content) {
  if (!Array.isArray(content)) return "";
  return content.map((c) => c?.type === "text" && typeof c.text === "string" ? c.text : "").filter(Boolean).join("");
}
function normalizePiThoughtText(content) {
  if (!Array.isArray(content)) return "";
  return content.map((block) => {
    if (typeof block !== "object" || block === null) return "";
    return block.type === "thinking" && typeof block.thinking === "string" ? block.thinking : "";
  }).join("");
}

// src/acp/core/translate/bash.ts
function isBashTool(toolName) {
  return toolName.toLowerCase() === "bash";
}
function bashCommand(value) {
  const record5 = value;
  const command = record5?.command ?? record5?.cmd ?? record5?.args?.command ?? record5?.args?.cmd ?? record5?.input?.command ?? record5?.input?.cmd ?? record5?.rawInput?.command ?? record5?.rawInput?.cmd ?? record5?.toolInput?.command ?? record5?.toolInput?.cmd ?? record5?.details?.command ?? record5?.details?.cmd;
  return typeof command === "string" && command.trim() ? command : void 0;
}
function bashResultText(result) {
  const parts = piResultParts(result);
  if (parts.contentText !== void 0) return parts.contentText;
  return [parts.stdout, parts.stderr].filter((part) => typeof part === "string" && part.length > 0).join("\n");
}
function bashExitCode(result, isError) {
  return piResultParts(result).exitCode ?? (isError ? 1 : 0);
}
function bashOutputDelta(previous, next) {
  return next.startsWith(previous) ? next.slice(previous.length) : next;
}

// src/acp/core/translate/tool-events.ts
import { randomUUID as randomUUID4 } from "node:crypto";
import { readFileSync as readFileSync4 } from "node:fs";
import { isAbsolute, resolve as resolvePath } from "node:path";
function isRecord2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function subagentSessionIdFromFile(file) {
  if (!file) return void 0;
  const base = file.replace(/^.*[\\/]/, "").replace(/\.jsonl$/i, "");
  const separator = base.indexOf("_");
  const id = separator >= 0 && separator + 1 < base.length ? base.slice(separator + 1) : base;
  return id || void 0;
}
function subagentDetailsFromResult(value) {
  const outer = isRecord2(value) ? value : void 0;
  const details = outer && isRecord2(outer.details) ? outer.details : void 0;
  if (!details) return null;
  const legacyAgentId = typeof details.outputFile === "string" ? details.outputFile.replace(/^.*[\\/]/, "").match(/^agent-([a-f0-9]{8})\.output\.md$/)?.[1] : void 0;
  const agentId = typeof details.agentId === "string" && details.agentId.trim() ? details.agentId.trim() : legacyAgentId;
  if (!agentId) return null;
  const string3 = (key) => {
    const item = details[key];
    return typeof item === "string" && item.trim() ? item : void 0;
  };
  return {
    agentId,
    sessionFile: string3("sessionFile"),
    outputFile: string3("outputFile"),
    status: string3("status"),
    resumed: details.resumed === true,
    name: string3("name"),
    agentType: string3("agentType"),
    description: string3("description"),
    prompt: string3("prompt"),
    error: string3("error")
  };
}
function workflowDetailsFromResult(value) {
  const outer = isRecord2(value) ? value : void 0;
  const details = outer && isRecord2(outer.details) ? outer.details : void 0;
  if (!details) return null;
  const runId = typeof details.runId === "string" && details.runId.trim() ? details.runId.trim() : void 0;
  if (!runId || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(runId)) return null;
  const string3 = (key) => {
    const item = details[key];
    return typeof item === "string" && item.trim() ? item : void 0;
  };
  return {
    runId,
    taskId: string3("taskId"),
    workflowName: string3("workflowName"),
    description: string3("description"),
    transcriptDir: string3("transcriptDir"),
    status: string3("status")
  };
}
function parentSubagentMeta(agentId, sessionId) {
  return { subagent: { agentId, sessionId } };
}
function childSubagentMeta(parentToolCallId, agentId, sessionId) {
  return { parentToolCallId, subagent: { parentToolCallId, agentId, sessionId } };
}
function parentSubagentMetaFromResult(value) {
  const details = subagentDetailsFromResult(value);
  if (!details) return void 0;
  const sessionId = subagentSessionIdFromFile(details.sessionFile) ?? details.agentId;
  return parentSubagentMeta(details.agentId, sessionId);
}
function toToolKind(toolName) {
  switch (toolName) {
    case "read":
      return "read";
    case "write":
    case "edit":
      return "edit";
    case "bash":
      return "execute";
    case "grep":
    case "find":
    case "ls":
    case "rg":
      return "search";
    case "trash":
    case "rm":
      return "delete";
    case "mv":
    case "move":
    case "rename":
      return "move";
    case "fetch":
    case "web_fetch":
      return "fetch";
    case "todo":
      return "think";
    default:
      return "other";
  }
}
function findUniqueLineNumber(text3, needle) {
  if (!needle) return void 0;
  const first = text3.indexOf(needle);
  if (first < 0) return void 0;
  const second = text3.indexOf(needle, first + needle.length);
  if (second >= 0) return void 0;
  let line = 1;
  for (let i = 0; i < first; i += 1) {
    if (text3.charCodeAt(i) === 10) line += 1;
  }
  return line;
}
function getToolPath(args) {
  const record5 = args;
  if (typeof record5?.path === "string") return record5.path;
  if (typeof record5?.file_path === "string") return record5.file_path;
  return void 0;
}
function getEditOldTexts(args) {
  const record5 = args;
  const oldTexts = [];
  let edits = record5?.edits;
  if (typeof edits === "string") {
    try {
      edits = JSON.parse(edits);
    } catch {
      edits = void 0;
    }
  }
  const legacyPaired = typeof record5?.oldText === "string" && typeof record5?.newText === "string" ? record5.oldText : void 0;
  if (legacyPaired !== void 0) oldTexts.push(legacyPaired);
  const malformed = [];
  if (Array.isArray(edits)) {
    for (const edit of edits) {
      const item = edit;
      if (typeof item?.oldText !== "string") continue;
      if (typeof item.newText === "string") {
        if (!oldTexts.includes(item.oldText)) oldTexts.push(item.oldText);
      } else if (!malformed.includes(item.oldText)) {
        malformed.push(item.oldText);
      }
    }
  }
  if (typeof record5?.oldText === "string" && !oldTexts.includes(record5.oldText)) oldTexts.push(record5.oldText);
  oldTexts.push(...malformed);
  return oldTexts;
}
function toToolCallLocations(args, cwd, line) {
  const path = getToolPath(args);
  if (!path) return void 0;
  const resolvedPath = isAbsolute(path) ? path : resolvePath(cwd, path);
  return [{ path: resolvedPath, ...typeof line === "number" ? { line } : {} }];
}
function parsePartialArgs(partialArgs) {
  const s = String(partialArgs ?? "");
  if (!s) return void 0;
  try {
    return JSON.parse(s);
  } catch {
    return { partialArgs: s };
  }
}
function streamedToolCall(ame) {
  if (ame.toolCall) return ame.toolCall;
  const content = ame.partial?.content;
  return content?.[ame.contentIndex ?? 0];
}
var ToolCallProjector = class {
  emit;
  cwd;
  // Track tool call statuses and ensure they are monotonic (pending -> in_progress -> completed).
  // Some pi events can arrive out of order (e.g. late toolcall_* deltas after execution starts),
  // and clients may hide progress if we ever downgrade back to `pending`.
  currentToolCalls = /* @__PURE__ */ new Map();
  terminalToolCalls = /* @__PURE__ */ new Set();
  // For ACP diff support: capture file contents before edit/write mutations,
  // then emit ToolCallContent {type:"diff"}.
  fileSnapshots = /* @__PURE__ */ new Map();
  fileMutationToolCallIds = /* @__PURE__ */ new Set();
  bashToolCallIds = /* @__PURE__ */ new Set();
  toolOutputSnapshots = /* @__PURE__ */ new Map();
  bashOutputSnapshots = /* @__PURE__ */ new Map();
  constructor(opts) {
    this.emit = opts.emit;
    this.cwd = opts.cwd;
  }
  /** True once a tool call reached a terminal state; later pi events for it are dropped. */
  isTerminal(toolCallId) {
    return this.terminalToolCalls.has(toolCallId);
  }
  /** Project a streamed toolcall_start/delta/end assistant message event. */
  onStreamed(ame) {
    const toolCall2 = streamedToolCall(ame);
    const toolCallId = String(toolCall2?.id ?? "");
    const toolName = String(toolCall2?.name ?? "tool");
    if (!toolCallId) return;
    if (this.terminalToolCalls.has(toolCallId)) return;
    const args = toolCall2?.arguments;
    const rawInput = args && typeof args === "object" ? args : parsePartialArgs(toolCall2?.partialArgs);
    const locations = toToolCallLocations(rawInput, this.cwd);
    const existingStatus = this.currentToolCalls.get(toolCallId);
    const status = existingStatus ?? "pending";
    if (isBashTool(toolName)) {
      if (!existingStatus) this.currentToolCalls.set(toolCallId, "pending");
      this.emitBashToolCall({
        type: existingStatus ? "tool_call_update" : "tool_call",
        toolCallId,
        toolName,
        args: rawInput,
        status,
        locations,
        includeTerminal: !existingStatus
      });
    } else if (!existingStatus) {
      this.currentToolCalls.set(toolCallId, "pending");
      this.emit({
        type: "tool_call",
        toolCallId,
        title: toolName,
        name: toolName,
        kind: toToolKind(toolName),
        status,
        locations,
        rawInput
      });
    } else {
      this.emit({
        type: "tool_call_update",
        toolCallId,
        status,
        locations,
        rawInput
      });
    }
  }
  /** Project a tool_execution_start event. */
  onStart(ev) {
    const toolCallId = String(ev.toolCallId ?? randomUUID4());
    const toolName = String(ev.toolName ?? "tool");
    const args = ev.args;
    let line;
    if (isBashTool(toolName)) {
      const locations2 = toToolCallLocations(args, this.cwd);
      const existingStatus = this.currentToolCalls.get(toolCallId);
      this.currentToolCalls.set(toolCallId, "in_progress");
      this.emitBashToolCall({
        type: existingStatus ? "tool_call_update" : "tool_call",
        toolCallId,
        toolName,
        args,
        status: "in_progress",
        locations: locations2,
        includeTerminal: !existingStatus
      });
      return;
    }
    const isFileMutation = toolName === "edit" || toolName === "write";
    let snapshotOldText;
    if (isFileMutation) {
      this.fileMutationToolCallIds.add(toolCallId);
      const p = getToolPath(args);
      if (p) {
        try {
          const abs = isAbsolute(p) ? p : resolvePath(this.cwd, p);
          snapshotOldText = readFileSync4(abs, "utf8");
          this.fileSnapshots.set(toolCallId, { path: p, oldText: snapshotOldText });
          if (toolName === "edit") {
            for (const needle of getEditOldTexts(args)) {
              line = findUniqueLineNumber(snapshotOldText, needle);
              if (typeof line === "number") break;
            }
          }
        } catch {
          snapshotOldText = null;
          this.fileSnapshots.set(toolCallId, { path: p, oldText: null });
        }
      }
    }
    const locations = toToolCallLocations(args, this.cwd, line);
    if (!this.currentToolCalls.has(toolCallId)) {
      this.currentToolCalls.set(toolCallId, "in_progress");
      this.emit({
        type: "tool_call",
        toolCallId,
        title: toolName,
        name: toolName,
        kind: toToolKind(toolName),
        status: "in_progress",
        locations,
        rawInput: args
      });
    } else {
      this.currentToolCalls.set(toolCallId, "in_progress");
      this.emit({
        type: "tool_call_update",
        toolCallId,
        status: "in_progress",
        locations,
        rawInput: args
      });
    }
  }
  /** Project a tool_execution_update event. */
  onUpdate(ev) {
    const toolCallId = String(ev.toolCallId ?? "");
    if (!toolCallId) return;
    const partial2 = ev.partialResult;
    if (this.bashToolCallIds.has(toolCallId)) {
      this.emitBashOutputUpdate({ toolCallId, status: "in_progress", result: partial2 });
      return;
    }
    const meta = parentSubagentMetaFromResult(partial2);
    const output2 = toolResultToText(partial2);
    const previous = this.toolOutputSnapshots.get(toolCallId) ?? "";
    const delta = output2.startsWith(previous) ? output2.slice(previous.length) : output2;
    this.toolOutputSnapshots.set(toolCallId, output2);
    if (delta) this.emit({ type: "tool_call_content_chunk", toolCallId, content: { type: "content", content: { type: "text", text: delta } }, ...meta ? { _meta: meta } : {} });
    const content = this.fileMutationToolCallIds.has(toolCallId) ? [] : toolResultToContent(partial2);
    this.emit({
      type: "tool_call_update",
      toolCallId,
      status: "in_progress",
      content: content.length ? content : void 0,
      ...this.fileMutationToolCallIds.has(toolCallId) ? {} : { rawOutput: partial2 },
      ...meta ? { _meta: meta } : {}
    });
  }
  /** Project a tool_execution_end event. */
  onEnd(ev) {
    const toolCallId = String(ev.toolCallId ?? "");
    if (!toolCallId) return;
    const result = ev.result;
    const isError = Boolean(ev.isError);
    if (this.bashToolCallIds.has(toolCallId)) {
      this.emitBashOutputUpdate({
        toolCallId,
        status: isError ? "failed" : "completed",
        result,
        isError
      });
      this.cleanupToolCall(toolCallId);
      return;
    }
    const snapshot = this.fileSnapshots.get(toolCallId);
    let content;
    let hasStructuredDiff = false;
    if (!isError && snapshot) {
      try {
        const abs = isAbsolute(snapshot.path) ? snapshot.path : resolvePath(this.cwd, snapshot.path);
        const newText = readFileSync4(abs, "utf8");
        if (snapshot.oldText === null || newText !== snapshot.oldText) {
          hasStructuredDiff = true;
          content = [
            {
              type: "diff",
              path: snapshot.path,
              ...isAbsolute(snapshot.path) ? {} : { absolutePath: abs },
              oldText: snapshot.oldText,
              newText
            }
          ];
        }
      } catch {
      }
    }
    if (!content && !hasStructuredDiff) {
      const resultContent = toolResultToContent(result);
      if (resultContent.length) content = resultContent;
    }
    const meta = parentSubagentMetaFromResult(result);
    this.emit({
      type: "tool_call_update",
      toolCallId,
      status: isError ? "failed" : "completed",
      content,
      ...hasStructuredDiff ? {} : { rawOutput: result },
      ...meta ? { _meta: meta } : {}
    });
    this.cleanupToolCall(toolCallId);
  }
  /** Fail every tool call that has not reached a terminal state (turn cancelled, process gone). */
  failOutstanding(message) {
    for (const toolCallId of this.currentToolCalls.keys()) {
      this.emit({
        type: "tool_call_update",
        toolCallId,
        status: "failed",
        content: [{ type: "content", content: { type: "text", text: message } }],
        ...this.bashToolCallIds.has(toolCallId) ? { terminal: { exitCode: 1 } } : {}
      });
      this.cleanupToolCall(toolCallId);
    }
  }
  emitBashToolCall(params) {
    this.bashToolCallIds.add(params.toolCallId);
    this.emit({
      type: params.type,
      toolCallId: params.toolCallId,
      title: bashCommand(params.args) ?? params.toolName,
      name: params.toolName,
      kind: "execute",
      status: params.status,
      locations: params.locations,
      ...params.includeTerminal ? { terminal: { cwd: this.cwd } } : {}
    });
  }
  emitBashOutputUpdate(params) {
    const text3 = bashResultText(params.result);
    const previous = this.bashOutputSnapshots.get(params.toolCallId) ?? "";
    const delta = bashOutputDelta(previous, text3);
    this.bashOutputSnapshots.set(params.toolCallId, text3);
    const terminal = {
      ...delta ? { data: delta } : {},
      ...params.status === "completed" || params.status === "failed" ? { exitCode: bashExitCode(params.result, Boolean(params.isError)) } : {}
    };
    this.emit({
      type: "tool_call_update",
      toolCallId: params.toolCallId,
      status: params.status,
      ...params.status !== "in_progress" ? { rawOutput: params.result } : {},
      ...Object.keys(terminal).length ? { terminal } : {}
    });
  }
  cleanupToolCall(toolCallId) {
    this.terminalToolCalls.add(toolCallId);
    this.currentToolCalls.delete(toolCallId);
    this.fileSnapshots.delete(toolCallId);
    this.fileMutationToolCallIds.delete(toolCallId);
    this.bashToolCallIds.delete(toolCallId);
    this.bashOutputSnapshots.delete(toolCallId);
    this.toolOutputSnapshots.delete(toolCallId);
  }
};

// src/acp/core/translate/replay.ts
function piMessageToUpdates(message, opts) {
  const updates = translatePiMessage(message, opts);
  return withMeta(opts.resetContent ? withReplayResets(updates) : updates, opts.meta);
}
function withReplayResets(updates) {
  let previousId;
  const result = [];
  for (const update of updates) {
    if ((update.type === "agent_message_chunk" || update.type === "user_message_chunk" || update.type === "agent_thought_chunk") && update.messageId && update.messageId !== previousId) {
      previousId = update.messageId;
      const type = update.type === "agent_message_chunk" ? "agent_message" : update.type === "user_message_chunk" ? "user_message" : "agent_thought";
      result.push({ type, messageId: update.messageId, content: [] });
    }
    result.push(update);
  }
  return result;
}
function withMeta(updates, meta) {
  if (!meta) return updates;
  return updates.map((update) => ({ ...update, _meta: meta }));
}
function translatePiMessage(message, opts) {
  const m = message;
  const role = String(m?.role ?? "");
  if (role === "user") {
    const messageId = opts.nextMessageId(message);
    const text3 = normalizePiMessageText(m?.content);
    if (!text3) return [];
    return [
      {
        type: "user_message_chunk",
        messageId,
        content: { type: "text", text: text3 }
      }
    ];
  }
  if (role === "assistant") {
    const messageId = opts.nextMessageId(message);
    const updates = [];
    const thinking = normalizePiThoughtText(m?.content);
    if (thinking) {
      updates.push({
        type: "agent_thought_chunk",
        messageId: `${messageId}:thought`,
        content: { type: "text", text: thinking }
      });
    }
    const text3 = normalizePiAssistantText(m?.content);
    if (text3) {
      updates.push({
        type: "agent_message_chunk",
        messageId,
        content: { type: "text", text: text3 }
      });
    }
    return updates;
  }
  if (role === "custom") {
    return customMessageUpdates(m);
  }
  if (role === "toolResult") {
    const toolName = String(m?.toolName ?? "tool");
    const toolCallId = String(m?.toolCallId ?? crypto.randomUUID());
    const isError = Boolean(m?.isError);
    const status = isError ? "failed" : "completed";
    if (isBashTool(toolName)) {
      const text3 = bashResultText(m);
      return [
        {
          type: "tool_call",
          toolCallId,
          title: bashCommand(m) ?? toolName,
          name: toolName,
          kind: "execute",
          status,
          terminal: { cwd: opts.cwd }
        },
        {
          type: "tool_call_update",
          toolCallId,
          status,
          rawOutput: m,
          terminal: {
            ...text3 ? { data: text3 } : {},
            exitCode: bashExitCode(m, isError)
          }
        }
      ];
    }
    const content = opts.richToolContent(m);
    const subagentMeta = opts.subagentMeta?.(m) ?? parentSubagentMetaFromResult(m);
    return [
      {
        type: "tool_call",
        toolCallId,
        title: toolName === "Agent" && subagentMeta ? "Agent: subagent" : toolName,
        name: toolName,
        kind: toToolKind(toolName),
        status,
        rawInput: null,
        rawOutput: m,
        ...subagentMeta ? { _meta: subagentMeta } : {}
      },
      {
        type: "tool_call_update",
        toolCallId,
        status,
        content: content.length ? content : null,
        rawOutput: m,
        ...subagentMeta ? { _meta: subagentMeta } : {}
      }
    ];
  }
  return [];
}

// src/acp/core/extension-ui.ts
var CONFIRM_OPTIONS = [
  { optionId: "yes", name: "Yes", kind: "allow_once" },
  { optionId: "no", name: "No", kind: "reject_once" }
];
var SECRET_DISCLOSURE = "Do not enter passwords, tokens, or other secrets.";
var CREDENTIAL_TEXT = /\b(?:passwords?|passphrases?|secrets?|credentials?|api[\s_-]*keys?|(?:(?:api|access|refresh|auth(?:entication)?|bearer|session)[\s_-]*)?tokens?|(?:private|ssh)[\s_-]*keys?)\b/i;
var SECRET_FLAGS = ["sensitive", "password", "secret", "isSensitive", "isPassword", "isSecret"];
async function handleExtensionUiRequest(event, host) {
  const method = text(event, "method");
  if (method === "notify") {
    const level = text(event, "notifyType");
    try {
      const message = text(event, "message") || "Pi notification";
      const severity = level === "warning" || level === "error" ? level : "info";
      await host.emit(piNoticeUpdate(message, severity, host.clientCapabilities?.session?.notices != null));
    } catch {
    }
    return;
  }
  if (method !== "select" && method !== "confirm" && method !== "input" && method !== "editor") return;
  const id = text(event, "id");
  if (!id) return;
  let replied = false;
  const reply = async (response) => {
    if (replied) return;
    replied = true;
    try {
      await host.sendResponse(host.signal?.aborted || host.conn.signal.aborted ? { id, cancelled: true } : response);
    } catch {
    }
  };
  const cancel = () => reply({ id, cancelled: true });
  try {
    if (method === "confirm") {
      const result2 = await waitForDialog(
        event,
        host,
        () => host.conn.requestPermission({
          sessionId: host.sessionId,
          toolCall: permissionToolCall(id, method, event),
          options: CONFIRM_OPTIONS
        })
      );
      if (result2.state === "expired") return;
      if (result2.state !== "answered" || result2.value?.outcome?.outcome !== "selected" || typeof result2.value.outcome.optionId !== "string") {
        return await cancel();
      }
      const optionId = result2.value.outcome.optionId;
      if (optionId !== "yes" && optionId !== "no") return await cancel();
      return await reply({ id, confirmed: optionId === "yes" });
    }
    const title = text(event, "title") ?? `Pi ${method}`;
    let options;
    if (method === "select") {
      const raw = event.options;
      if (!Array.isArray(raw) || raw.length === 0 || !raw.every((option) => typeof option === "string")) {
        return await cancel();
      }
      options = raw;
      if (!host.clientCapabilities?.elicitation?.form) {
        const result2 = await waitForDialog(
          event,
          host,
          () => host.conn.requestPermission({
            sessionId: host.sessionId,
            toolCall: permissionToolCall(id, method, event),
            // Compatibility buttons only: option labels do not define authorization policy.
            options: raw.map((name, index2) => ({ optionId: `choice-${index2}`, name, kind: "allow_once" }))
          })
        );
        if (result2.state === "expired") return;
        if (result2.state !== "answered" || result2.value?.outcome?.outcome !== "selected" || typeof result2.value.outcome.optionId !== "string") {
          return await cancel();
        }
        const index = choiceIndex(result2.value.outcome.optionId);
        const value2 = index === null ? void 0 : options[index];
        return await reply(value2 === void 0 ? { id, cancelled: true } : { id, value: value2 });
      }
    } else {
      if (!isPlainTextRequest(event)) {
        await unsupported(host, method, "Sensitive or custom-schema text requests are not supported.");
        return await cancel();
      }
      if (!host.clientCapabilities?.elicitation?.form) {
        await unsupported(host, method, "This client does not support text forms.");
        return await cancel();
      }
    }
    const field = {
      type: "string",
      title,
      ...options ? { enum: [...new Set(options)] } : {},
      ...method === "input" && typeof event.placeholder === "string" ? { description: event.placeholder } : {},
      ...method === "editor" && typeof event.prefill === "string" ? { default: event.prefill } : {}
    };
    const result = await waitForDialog(
      event,
      host,
      () => host.conn.createElicitation({
        sessionId: host.sessionId,
        mode: "form",
        message: options ? title : `${title}

${SECRET_DISCLOSURE}`,
        requestedSchema: { type: "object", properties: { value: field }, required: ["value"] }
      })
    );
    if (result.state === "expired") return;
    if (result.state !== "answered" || !isAcceptedFormResponse(result.value)) return await cancel();
    const value = result.value.content.value;
    if (typeof value !== "string" || options && !options.includes(value)) return await cancel();
    await reply({ id, value });
  } catch {
    await cancel();
  }
}
function text(event, key) {
  return typeof event[key] === "string" ? event[key] : void 0;
}
function permissionToolCall(id, method, event) {
  const rawInput = { method };
  for (const key of ["title", "message", "options"]) {
    if (Object.hasOwn(event, key)) rawInput[key] = event[key];
  }
  const message = text(event, "message");
  return {
    toolCallId: `pi-ui-${id}`,
    title: text(event, "title") ?? `Pi ${method}`,
    kind: "other",
    status: "pending",
    rawInput,
    ...message ? { content: [{ type: "content", content: { type: "text", text: message } }] } : {}
  };
}
function choiceIndex(optionId) {
  const match = /^choice-(0|[1-9]\d*)$/.exec(optionId);
  if (!match) return null;
  const index = Number(match[1]);
  return Number.isSafeInteger(index) ? index : null;
}
function isPlainTextRequest(event) {
  if (SECRET_FLAGS.some((key) => event[key] !== void 0 && event[key] !== null && event[key] !== false)) return false;
  if (event.inputType !== void 0 && event.inputType !== "text" && event.inputType !== "textarea") return false;
  if (event.type !== void 0 && event.type !== "extension_ui_request") return false;
  if (["schema", "requestedSchema", "properties", "format"].some((key) => Object.hasOwn(event, key))) return false;
  for (const key of ["title", "message", "placeholder", "prefill"]) {
    if (event[key] !== void 0 && typeof event[key] !== "string") return false;
  }
  return !["title", "message", "placeholder"].some((key) => CREDENTIAL_TEXT.test(text(event, key) ?? ""));
}
function isAcceptedFormResponse(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record5 = value;
  if (record5.action !== "accept") return false;
  return typeof record5.content === "object" && record5.content !== null && !Array.isArray(record5.content);
}
async function unsupported(host, method, reason) {
  await host.emit({
    type: "agent_message_chunk",
    content: { type: "text", text: formatPiNotice(`Pi ${method} UI request cancelled. ${reason}`) }
  });
}
function waitForDialog(event, host, request) {
  const signals = [...new Set([host.signal, host.conn.signal].filter((signal) => !!signal))];
  if (signals.some((signal) => signal.aborted)) return Promise.resolve({ state: "cancelled" });
  const timeout = event.timeout;
  const timeoutMs = typeof timeout === "number" && Number.isFinite(timeout) && timeout > 0 ? timeout : void 0;
  const deadline = timeoutMs === void 0 ? void 0 : performance.now() + timeoutMs;
  return new Promise((resolve8) => {
    let settled = false;
    let timer;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer !== void 0) clearTimeout(timer);
      for (const signal of signals) signal.removeEventListener("abort", aborted2);
      resolve8(result);
    };
    const aborted2 = () => finish({ state: "cancelled" });
    const expire = () => {
      const remaining = (deadline ?? 0) - performance.now();
      if (remaining <= 0) finish({ state: "expired" });
      else timer = setTimeout(expire, Math.min(remaining, 2147483647));
    };
    for (const signal of signals) signal.addEventListener("abort", aborted2, { once: true });
    if (timeoutMs !== void 0) timer = setTimeout(expire, Math.min(timeoutMs, 2147483647));
    try {
      request().then(
        (value) => {
          if (deadline !== void 0 && performance.now() >= deadline) finish({ state: "expired" });
          else if (signals.some((signal) => signal.aborted)) finish({ state: "cancelled" });
          else finish({ state: "answered", value });
        },
        () => finish({ state: "cancelled" })
      );
    } catch {
      finish({ state: "cancelled" });
    }
  });
}

// src/acp/core/translate/message-id.ts
import { randomUUID as randomUUID5 } from "node:crypto";
function messageKey(message) {
  if (typeof message !== "object" || message === null) return void 0;
  const record5 = message;
  if (record5.role !== "assistant" && record5.role !== "user") return void 0;
  if (typeof record5.timestamp !== "number" || !Number.isFinite(record5.timestamp)) return void 0;
  return `${record5.role}:${record5.timestamp}`;
}
var MessageIds = class {
  occurrences = /* @__PURE__ */ new Map();
  prefix;
  constructor(prefix = "pi-acp") {
    this.prefix = prefix;
  }
  next(message) {
    const key = messageKey(message);
    if (!key) return `${this.prefix}:${randomUUID5()}`;
    const occurrence = (this.occurrences.get(key) ?? 0) + 1;
    this.occurrences.set(key, occurrence);
    return `${this.prefix}:${key}:${occurrence}`;
  }
  seed(messages) {
    this.occurrences.clear();
    for (const message of messages) {
      if (messageKey(message)) this.next(message);
    }
  }
};

// src/acp/core/subagent-bridge.ts
import { closeSync as closeSync3, existsSync as existsSync3, lstatSync, openSync as openSync3, readdirSync as readdirSync2, readFileSync as readFileSync5, readSync, statSync as statSync3, watch } from "node:fs";
import { basename, dirname as dirname3, isAbsolute as isAbsolute2, join as join5, relative, resolve as resolve3, sep as sep2 } from "node:path";
var POLL_MS = 100;
var MAX_SUBAGENT_DEPTH = 8;
var TERMINAL_STATES = /* @__PURE__ */ new Set(["completed", "failed", "stopped"]);
var TERMINAL_WORKFLOW_STATES = /* @__PURE__ */ new Set(["completed", "failed", "stopped"]);
function isRecord3(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function text2(value) {
  return typeof value === "string" && value.trim() ? value.trim() : void 0;
}
function isTerminalSubagentState(state) {
  return state !== null && TERMINAL_STATES.has(state);
}
function within(base, path) {
  const rel = relative(resolve3(base), resolve3(path));
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep2}`) && !isAbsolute2(rel);
}
function noLinksWithin(base, path) {
  try {
    if (lstatSync(base, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
    const rel = relative(resolve3(base), resolve3(path));
    if (!rel || rel === ".." || rel.startsWith(`..${sep2}`) || isAbsolute2(rel)) return false;
    let current = resolve3(base);
    for (const segment of rel.split(sep2)) {
      current = join5(current, segment);
      const stat = lstatSync(current, { throwIfNoEntry: false });
      if (!stat) return true;
      if (stat.isSymbolicLink()) return false;
    }
    return true;
  } catch {
    return false;
  }
}
function readPiSessionFileHeader(file) {
  try {
    const fd = openSync3(file, "r");
    try {
      const buf = Buffer.alloc(64 * 1024);
      const n = readSync(fd, buf, 0, buf.length, 0);
      if (n <= 0) return null;
      const line = buf.subarray(0, n).toString("utf8").split(/\r?\n/)[0];
      if (!line) return null;
      const value = JSON.parse(line);
      if (!isRecord3(value) || value.type !== "session") return null;
      const sessionId = text2(value.id);
      const cwd = text2(value.cwd);
      return sessionId && cwd ? { sessionId, cwd } : null;
    } finally {
      closeSync3(fd);
    }
  } catch {
    return null;
  }
}
function subagentScope(parentSessionFile) {
  if (!parentSessionFile) return null;
  const parent = resolve3(parentSessionFile);
  const header = readPiSessionFileHeader(parent);
  if (!header || !/^[\w-]+$/.test(header.sessionId)) return null;
  const root = join5(dirname3(parent), "subagents");
  const directory = join5(root, header.sessionId);
  if (existsSync3(root)) {
    const stat = lstatSync(root, { throwIfNoEntry: false });
    if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) return null;
  }
  return { root, directory, parentPiId: header.sessionId };
}
function workflowScope(parentSessionFile, runId) {
  if (!parentSessionFile || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(runId)) return null;
  const parent = resolve3(parentSessionFile);
  const header = readPiSessionFileHeader(parent);
  if (!header || !/^[\w-]+$/.test(header.sessionId)) return null;
  const root = join5(dirname3(parent), "workflows");
  if (existsSync3(root)) {
    const stat = lstatSync(root, { throwIfNoEntry: false });
    if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) return null;
  }
  const runDir = join5(root, header.sessionId, runId);
  const agentsDir = join5(runDir, "agents");
  const runFile = join5(runDir, "run.json");
  if (!noLinksWithin(root, runDir) || !noLinksWithin(root, agentsDir)) return null;
  return { scope: { root, directory: agentsDir, parentPiId: header.sessionId }, runFile, agentsDir };
}
function validatedChildFile(scope, candidate) {
  if (typeof candidate !== "string" || !candidate.trim()) return null;
  const file = resolve3(candidate);
  if (!within(scope.directory, file) || dirname3(file) !== scope.directory) return null;
  if (!basename(file).endsWith(".jsonl")) return null;
  if (!noLinksWithin(scope.root, file)) return null;
  const sessionId = subagentSessionIdFromFile(file);
  if (!sessionId) return null;
  if (existsSync3(file)) {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat || !stat.isFile() || stat.isSymbolicLink()) return null;
    const header = readPiSessionFileHeader(file);
    if (!header || header.sessionId !== sessionId) return null;
  }
  return { file, sessionId };
}
function parseWorktree(value) {
  if (!isRecord3(value)) return void 0;
  const path = text2(value.path);
  if (!path || !isAbsolute2(path)) return void 0;
  const branch = text2(value.branch);
  const state = text2(value.state);
  return { path, ...branch ? { branch } : {}, ...state ? { state } : {} };
}
function readMeta(file, agentId, scope) {
  try {
    if (!noLinksWithin(scope.root, file)) return null;
    const parsed = JSON.parse(readFileSync5(file, "utf8"));
    if (!isRecord3(parsed) || parsed.id !== agentId) return null;
    if (typeof parsed.directory !== "string" || resolve3(parsed.directory) !== resolve3(scope.directory)) return null;
    const expectedOutput = join5(scope.directory, `agent-${agentId}.output.md`);
    if (typeof parsed.outputFile !== "string" || resolve3(parsed.outputFile) !== resolve3(expectedOutput)) return null;
    if (parsed.sessionFile !== void 0 && typeof parsed.sessionFile !== "string") return null;
    const state = typeof parsed.state === "string" && ["starting", "running", "idle", "interrupted", "completed", "failed", "stopped"].includes(parsed.state) ? parsed.state : null;
    const worktree = parseWorktree(parsed.worktree);
    const rawCwd = text2(parsed.cwd);
    const cwd = rawCwd && isAbsolute2(rawCwd) ? rawCwd : worktree?.path;
    return {
      state,
      ...typeof parsed.sessionFile === "string" ? { sessionFile: parsed.sessionFile } : {},
      ...text2(parsed.error) ? { error: text2(parsed.error) } : {},
      ...text2(parsed.name) ? { name: text2(parsed.name) } : {},
      ...text2(parsed.definitionName) ? { definitionName: text2(parsed.definitionName) } : {},
      ...text2(parsed.description) ? { description: text2(parsed.description) } : {},
      ...cwd ? { cwd } : {},
      ...text2(parsed.model) ? { model: text2(parsed.model) } : {},
      ...text2(parsed.thinkingLevel) ? { thinkingLevel: text2(parsed.thinkingLevel) } : {},
      ...text2(parsed.kind) ? { kind: text2(parsed.kind) } : {},
      ...text2(parsed.backend) ? { backend: text2(parsed.backend) } : {},
      ...typeof parsed.foreground === "boolean" ? { foreground: parsed.foreground } : {},
      runId: text2(parsed.runId),
      ...parsed.stoppedByUser === true ? { stoppedByUser: true } : {},
      ...parsed.cancelledByParent === true ? { cancelledByParent: true } : {},
      ...worktree ? { worktree } : {}
    };
  } catch {
    return null;
  }
}
function readWorkflowState(runFile, scope) {
  try {
    if (!noLinksWithin(scope.root, runFile) || !existsSync3(runFile)) return null;
    const parsed = JSON.parse(readFileSync5(runFile, "utf8"));
    return isRecord3(parsed) && typeof parsed.state === "string" ? parsed.state : null;
  } catch {
    return null;
  }
}
function resolveArtifactInScope(scope, agentId, options = {}) {
  if (!/^[a-f0-9]{8}$/.test(agentId)) return null;
  const metaFile = join5(scope.directory, `agent-${agentId}.meta.json`);
  let meta = readMeta(metaFile, agentId, scope);
  const resolved = validatedChildFile(scope, options.sessionFile) ?? validatedChildFile(scope, meta?.sessionFile);
  const sessionFile = resolved?.file ?? null;
  if (meta?.sessionFile !== void 0 && resolve3(meta.sessionFile) !== sessionFile) meta = null;
  let cwd = "";
  if (sessionFile && existsSync3(sessionFile)) cwd = readPiSessionFileHeader(sessionFile)?.cwd ?? "";
  if (!cwd && meta?.cwd) cwd = meta.cwd;
  return {
    agentId,
    sessionId: resolved?.sessionId ?? agentId,
    sessionFile,
    metaFile,
    cwd,
    state: meta?.state ?? null,
    ...meta?.error ? { error: meta.error } : {},
    ...meta?.name ? { name: meta.name } : {},
    ...meta?.definitionName ? { definitionName: meta.definitionName } : {},
    ...meta?.description ? { description: meta.description } : {},
    ...meta?.model ? { model: meta.model } : {},
    ...meta?.thinkingLevel ? { thinkingLevel: meta.thinkingLevel } : {},
    ...meta?.kind ? { kind: meta.kind } : {},
    ...meta?.backend ? { backend: meta.backend } : {},
    ...meta?.foreground !== void 0 ? { foreground: meta.foreground } : {},
    ...meta?.runId ? { runId: meta.runId } : {},
    ...meta?.stoppedByUser ? { stoppedByUser: true } : {},
    ...meta?.cancelledByParent ? { cancelledByParent: true } : {},
    ...meta?.worktree ? { worktree: meta.worktree } : {}
  };
}
function entryMessage(entry) {
  if (!isRecord3(entry)) return null;
  if (entry.type === "message" && isRecord3(entry.message)) return entry.message;
  if (entry.type === "custom_message") return { ...entry, role: "custom" };
  return null;
}
function scopeMeta(parentToolCallId, agentId, sessionId) {
  return parentToolCallId ? childSubagentMeta(parentToolCallId, agentId, sessionId) : { subagent: { agentId, sessionId } };
}
function withChildSession(update, child) {
  if (!child || update.type !== "tool_call_update" || !("content" in update)) return update;
  if (!child.sessionFile && !child.converged) child.parentContent = update.content;
  return { ...update, sessionId: child.sessionId, _meta: parentSubagentMeta(child.agentId, child.sessionId) };
}
function translateChildHistory(child, parentToolCallId, raw, ids, skipUser = true, onFirstUser, onChildToolResult) {
  const meta = scopeMeta(parentToolCallId, child.agentId, child.sessionId);
  const updates = [];
  let lastText = "";
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const message = entryMessage(entry);
    if (!message) continue;
    if (message.role === "user") lastText = "";
    if (skipUser && message.role === "user") {
      skipUser = false;
      const firstText = normalizePiMessageText(message.content);
      if (firstText && onFirstUser) updates.push(...onFirstUser(firstText));
      continue;
    }
    skipUser = false;
    const nested = message.role === "toolResult" ? onChildToolResult?.(message) : void 0;
    const declaration = nested?.updates.shift();
    if (declaration) updates.push(declaration);
    for (const update of piMessageToUpdates(message, {
      resetContent: true,
      nextMessageId: () => ids.next(message),
      richToolContent: (result) => toolResultToContent(result),
      cwd: child.cwd
    })) {
      if (message.role === "assistant" && update.type === "agent_message_chunk" && update.content.type === "text") {
        lastText = update.content.text;
      }
      updates.push({ ...withChildSession(update, nested?.child), targetSessionId: child.sessionId, _meta: meta });
    }
    if (nested) updates.push(...nested.updates);
  }
  if (isTerminalSubagentState(child.state)) {
    const cancelled = child.state === "stopped" && (child.stoppedByUser || child.cancelledByParent);
    const stopReason = cancelled ? "cancelled" : child.state === "completed" ? "end_turn" : "error";
    const error2 = stopReason === "error" && child.error ? { code: -32603, message: child.error } : void 0;
    updates.push({
      type: "turn_state",
      state: "idle",
      stopReason,
      ...error2 ? { error: error2 } : {},
      targetSessionId: child.sessionId,
      _meta: meta
    });
  }
  return { updates, lastText };
}
function listMetaAgentIds(scope) {
  if (!existsSync3(scope.directory) || !noLinksWithin(scope.root, scope.directory)) return [];
  try {
    const ids = [];
    for (const name of readdirSync2(scope.directory)) {
      const match = /^agent-([a-f0-9]{8})\.meta\.json$/.exec(name);
      if (!match) continue;
      const file = join5(scope.directory, name);
      if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) continue;
      ids.push(match[1]);
    }
    return ids;
  } catch {
    return [];
  }
}
var SubagentBridge = class {
  rootSessionId;
  parentSessionFile;
  parentCwd;
  emit;
  isReplaying;
  onBackgroundFinished;
  onCancelSubagent;
  children = /* @__PURE__ */ new Map();
  launches = /* @__PURE__ */ new Map();
  workflows = /* @__PURE__ */ new Map();
  disposed = false;
  constructor(options) {
    this.parentSessionFile = options.parentSessionFile;
    this.parentCwd = options.parentCwd ?? "";
    const headerId = options.parentSessionFile ? readPiSessionFileHeader(options.parentSessionFile)?.sessionId : void 0;
    this.rootSessionId = options.parentSessionId ?? headerId ?? "root";
    this.emit = options.emit;
    this.isReplaying = options.isReplaying ?? (() => false);
    this.onBackgroundFinished = options.onBackgroundFinished ?? (() => {
    });
    this.onCancelSubagent = options.onCancelSubagent;
  }
  linkToolUpdate(update) {
    return update.type === "tool_call_update" ? withChildSession(update, this.launches.get(update.toolCallId)) : update;
  }
  /** Emits the initial subagent declaration before any tool_call_update references this child. */
  declareToolResult(parentToolCallId, value, promptText) {
    if (this.disposed) return void 0;
    const descriptor = this.upsertRootChild(parentToolCallId, value, promptText);
    if (!descriptor) return void 0;
    this.ensureDeclared(descriptor, (update) => this.emit(update));
    return parentSubagentMeta(descriptor.agentId, descriptor.sessionId);
  }
  /** Starts watching the child behind an Agent tool result and returns the parent-scope metadata. */
  onToolResult(parentToolCallId, value, replay = false, promptText) {
    if (this.disposed) return void 0;
    const descriptor = this.upsertRootChild(parentToolCallId, value, promptText);
    if (!descriptor) return void 0;
    if (!replay) {
      this.ensureDeclared(descriptor, (update) => this.emit(update));
      this.emitDispatchMessageIfReady(descriptor, (update) => this.emit(update));
    }
    this.attachWatchers(descriptor);
    if (!replay) this.poll(descriptor);
    return parentSubagentMeta(descriptor.agentId, descriptor.sessionId);
  }
  /** Watches workflow-spawned agent records under `<sessionDir>/workflows/<parentPiId>/<runId>/agents/`. */
  onWorkflowResult(parentToolCallId, value, replay = false) {
    if (this.disposed) return;
    const details = workflowDetailsFromResult(value);
    if (!details) return;
    const resolved = workflowScope(this.parentSessionFile, details.runId);
    if (!resolved) return;
    const existing = this.workflows.get(details.runId);
    const tracker = existing ?? {
      runId: details.runId,
      parentToolCallId,
      scope: resolved.scope,
      runFile: resolved.runFile,
      agentsDir: resolved.agentsDir,
      finished: false,
      children: /* @__PURE__ */ new Map()
    };
    this.workflows.set(details.runId, tracker);
    if (!replay) {
      this.pollWorkflow(tracker);
      if (!tracker.finished && !tracker.timer) {
        tracker.timer = setInterval(() => this.pollWorkflow(tracker), POLL_MS);
        tracker.timer.unref?.();
      }
    }
  }
  /** Replays workflow-spawned subagents during session/load or session/resume(replayFrom: start). */
  replayWorkflow(parentToolCallId, value, includeHistory = true) {
    this.onWorkflowResult(parentToolCallId, value, true);
    const details = workflowDetailsFromResult(value);
    if (!details) return [];
    const tracker = this.workflows.get(details.runId);
    if (!tracker) return [];
    const updates = [];
    for (const agentId of listMetaAgentIds(tracker.scope)) {
      const descriptor = this.upsertChildInScope({
        map: tracker.children,
        scope: tracker.scope,
        agentId,
        parentSessionId: this.rootSessionId,
        parentToolCallId,
        depth: 1,
        workflowRunId: tracker.runId
      });
      if (!descriptor) continue;
      updates.push(...this.restoreDescriptor(descriptor, includeHistory));
    }
    const wfState = readWorkflowState(tracker.runFile, tracker.scope);
    if (wfState && TERMINAL_WORKFLOW_STATES.has(wfState) && [...tracker.children.values()].every((child) => child.converged)) {
      tracker.finished = true;
      if (tracker.timer) clearInterval(tracker.timer);
      tracker.timer = void 0;
    } else if (!tracker.timer) {
      tracker.timer = setInterval(() => this.pollWorkflow(tracker), POLL_MS);
      tracker.timer.unref?.();
    }
    return updates;
  }
  /** Handles a SendMessage tool completion: mirrors outgoing/incoming session_message and re-watches resumed children. */
  onSendMessage(toolCallId, args, result) {
    if (this.disposed) return;
    const argRecord = isRecord3(args) ? args : void 0;
    const resRecord = isRecord3(result) ? result : void 0;
    const details = resRecord && isRecord3(resRecord.details) ? resRecord.details : void 0;
    const agentId = text2(details?.agentId);
    const targetName = text2(argRecord?.to);
    const descriptor = (agentId ? this.findByAgentId(agentId) : null) ?? (targetName ? this.findByName(targetName) : null);
    if (!descriptor) return;
    const resumed = details?.resumed === true;
    if (resumed) {
      descriptor.converged = false;
      descriptor.terminal = false;
      descriptor.resultStatus = null;
      descriptor.metaState = "running";
      descriptor.cancelled = false;
      descriptor.runId = void 0;
      descriptor.foreground = false;
      descriptor.lastText = "";
      descriptor.error = void 0;
      descriptor.finalStopReason = void 0;
      descriptor.finalError = void 0;
      descriptor.runSeq += 1;
      descriptor.lastDeclaredSignature = void 0;
      this.ensureDeclared(descriptor, (update) => this.emit(update));
      this.attachWatchers(descriptor);
    }
    const rawMessage = argRecord?.message;
    const messageText = typeof rawMessage === "string" ? rawMessage.trim() : isRecord3(rawMessage) ? text2(argRecord?.summary) ?? JSON.stringify(rawMessage) : void 0;
    if (messageText) {
      for (const update of this.sessionMessagePair(
        descriptor.parentSessionId,
        descriptor.sessionId,
        messageText,
        `pi-acp:sm:send:${toolCallId}`,
        descriptor
      )) this.emit(update);
    }
    if (resumed) this.poll(descriptor);
  }
  /** Mirrors a parent-wake agent-result custom message if converge() has not already emitted the return session_message. */
  onAgentResultMessage(agentId, contentText) {
    if (this.disposed || !contentText.trim()) return;
    const descriptor = this.findByAgentId(agentId);
    if (!descriptor || descriptor.resultMessageSentRun >= descriptor.runSeq) return;
    descriptor.resultMessageSentRun = descriptor.runSeq;
    for (const update of this.sessionMessagePair(
      descriptor.sessionId,
      descriptor.parentSessionId,
      contentText.trim(),
      `pi-acp:sm:result:${descriptor.agentId}:${descriptor.runId ?? descriptor.runSeq}`,
      descriptor
    )) this.emit(update);
  }
  restoreSavedSubagents() {
    for (const child of this.discoverChildren()) this.restoreDescriptor(child, false);
  }
  replay(parentToolCallId, value, includeHistory = true) {
    const descriptor = this.upsertRootChild(parentToolCallId, value);
    if (!descriptor) return [];
    if (descriptor.resultStatus && descriptor.metaState && !isTerminalSubagentState(descriptor.metaState)) {
      descriptor.terminal = false;
      descriptor.resultStatus = null;
      descriptor.foreground = false;
    }
    return this.restoreDescriptor(descriptor, includeHistory);
  }
  getSubagentInfo(sessionId) {
    const descriptor = this.findBySessionId(sessionId);
    if (!descriptor) return null;
    const live = !descriptor.converged && !descriptor.terminal && !isTerminalSubagentState(descriptor.metaState);
    return {
      agentId: descriptor.agentId,
      sessionId: descriptor.sessionId,
      parentSessionId: descriptor.parentSessionId,
      cwd: descriptor.cwd || this.parentCwd,
      sessionFile: descriptor.sessionFile,
      ...descriptor.model ? { model: descriptor.model } : {},
      ...descriptor.thinkingLevel ? { thinkingLevel: descriptor.thinkingLevel } : {},
      live,
      canCancel: this.canCancel(descriptor),
      state: this.stateSnapshot(descriptor)
    };
  }
  async cancelSubagent(sessionId) {
    if (this.disposed) return false;
    const descriptor = this.findBySessionId(sessionId);
    if (!descriptor || !this.canCancel(descriptor)) return false;
    const target = {
      agentId: descriptor.agentId,
      sessionId: descriptor.sessionId,
      metaFile: descriptor.metaFile
    };
    if (this.onCancelSubagent) {
      await this.onCancelSubagent(target);
      return true;
    }
    const cancelFile = join5(dirname3(descriptor.metaFile), `agent-${descriptor.agentId}.cancel`);
    if (!noLinksWithin(descriptor.scope.root, cancelFile) || !existsSync3(dirname3(cancelFile))) return false;
    try {
      writeJsonAtomic(cancelFile, {
        agentId: descriptor.agentId,
        sessionId: descriptor.sessionId,
        runId: descriptor.runId,
        requestedAt: Date.now()
      });
      return true;
    } catch {
      return false;
    }
  }
  backgroundChildren() {
    return this.allRootDescriptors().filter((child) => !child.foreground && !child.converged);
  }
  backgroundWork() {
    return this.backgroundChildren().map((child) => ({ type: "subagent", sessionId: child.sessionId }));
  }
  backgroundDeclarations() {
    return this.backgroundChildren().map((child) => this.buildSubagentUpdate(child));
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const descriptor of this.children.values()) this.disposeDescriptor(descriptor);
    this.children.clear();
    this.launches.clear();
    for (const tracker of this.workflows.values()) {
      if (tracker.timer) clearInterval(tracker.timer);
      tracker.timer = void 0;
      for (const child of tracker.children.values()) this.disposeDescriptor(child);
      tracker.children.clear();
    }
    this.workflows.clear();
  }
  disposeDescriptor(descriptor) {
    this.stopWatchers(descriptor);
    for (const child of descriptor.children.values()) this.disposeDescriptor(child);
    descriptor.children.clear();
  }
  upsertRootChild(parentToolCallId, value, promptText) {
    const details = subagentDetailsFromResult(value);
    if (!details) return null;
    const scope = subagentScope(this.parentSessionFile);
    if (!scope) return null;
    const child = this.upsertChildInScope({
      map: this.children,
      scope,
      agentId: details.agentId,
      parentSessionId: this.rootSessionId,
      parentToolCallId,
      depth: 1,
      // Only an Agent launch may supply a transcript path, status or prompt.
      details: parentToolCallId ? details : void 0,
      promptText
    });
    if (parentToolCallId && child) this.launches.set(parentToolCallId, child);
    return child;
  }
  upsertChildInScope(params) {
    const artifact = resolveArtifactInScope(params.scope, params.agentId, {
      sessionFile: params.details?.sessionFile
    });
    if (!artifact || !params.details && !artifact.state) return null;
    if (!params.details && !artifact.sessionFile && (params.map === this.children || !isTerminalSubagentState(artifact.state))) return null;
    const existing = params.map.get(params.agentId);
    const foreground = params.workflowRunId ? false : artifact.foreground ?? (params.details ? params.details.status !== "async_launched" : true);
    const descriptor = existing ?? {
      agentId: artifact.agentId,
      sessionId: artifact.sessionId,
      parentSessionId: params.parentSessionId,
      parentToolCallId: params.parentToolCallId,
      depth: params.depth,
      scope: params.scope,
      sessionFile: artifact.sessionFile,
      metaFile: artifact.metaFile,
      cwd: artifact.cwd,
      name: artifact.name ?? params.details?.name,
      definitionName: artifact.definitionName ?? params.details?.agentType,
      description: artifact.description ?? params.details?.description,
      model: artifact.model,
      thinkingLevel: artifact.thinkingLevel,
      kind: artifact.kind ?? (params.workflowRunId ? "workflow-agent" : void 0),
      backend: artifact.backend,
      worktree: artifact.worktree,
      workflowRunId: params.workflowRunId,
      terminal: false,
      converged: false,
      resultStatus: null,
      metaState: artifact.state,
      foreground,
      startAtEnd: params.details?.resumed === true,
      cancelled: false,
      dispatchedPrompt: text2(params.promptText) ?? params.details?.prompt,
      dispatchedPromptSent: false,
      runSeq: 1,
      resultMessageSentRun: 0,
      reportedChildBackground: false,
      offset: 0,
      partial: Buffer.alloc(0),
      ids: new MessageIds(`pi-acp:sub:${artifact.agentId}`),
      skipFirstUser: true,
      lastText: "",
      children: /* @__PURE__ */ new Map()
    };
    descriptor.agentId = artifact.agentId;
    if (params.parentToolCallId && !descriptor.parentToolCallId) descriptor.parentToolCallId = params.parentToolCallId;
    if (artifact.sessionFile) {
      descriptor.sessionFile = artifact.sessionFile;
      descriptor.cwd = artifact.cwd || descriptor.cwd;
      descriptor.sessionId = artifact.sessionId;
    } else if (artifact.cwd && !descriptor.cwd) {
      descriptor.cwd = artifact.cwd;
    }
    if (artifact.name) descriptor.name = artifact.name;
    else if (params.details?.name && !descriptor.name) descriptor.name = params.details.name;
    if (artifact.definitionName) descriptor.definitionName = artifact.definitionName;
    else if (params.details?.agentType && !descriptor.definitionName) descriptor.definitionName = params.details.agentType;
    if (artifact.description) descriptor.description = artifact.description;
    else if (params.details?.description && !descriptor.description) descriptor.description = params.details.description;
    if (artifact.model) descriptor.model = artifact.model;
    if (artifact.thinkingLevel) descriptor.thinkingLevel = artifact.thinkingLevel;
    if (artifact.kind) descriptor.kind = artifact.kind;
    if (artifact.backend) descriptor.backend = artifact.backend;
    if (artifact.worktree) descriptor.worktree = artifact.worktree;
    if (artifact.foreground !== void 0) descriptor.foreground = foreground;
    if (artifact.runId) descriptor.runId = artifact.runId;
    if (artifact.stoppedByUser || artifact.cancelledByParent) descriptor.cancelled = true;
    if (artifact.error) descriptor.error = artifact.error;
    else if (params.details?.error && !descriptor.error) descriptor.error = params.details.error;
    descriptor.metaState = artifact.state;
    if (!descriptor.dispatchedPrompt) descriptor.dispatchedPrompt = text2(params.promptText) ?? params.details?.prompt;
    const status = params.details?.status;
    if (status === "async_launched") descriptor.foreground = false;
    if (status === "completed" || status === "failed" || status === "stopped") {
      descriptor.resultStatus = status;
      descriptor.terminal = true;
    }
    if (isTerminalSubagentState(descriptor.metaState)) descriptor.terminal = true;
    params.map.set(params.agentId, descriptor);
    return descriptor;
  }
  restoreDescriptor(descriptor, includeHistory) {
    descriptor.converged = !descriptor.metaState && !descriptor.resultStatus;
    if (descriptor.converged) this.stopWatchers(descriptor);
    if (!includeHistory) {
      if (descriptor.sessionFile) {
        try {
          descriptor.offset = statSync3(descriptor.sessionFile).size;
        } catch {
        }
      }
      descriptor.skipFirstUser = false;
      descriptor.dispatchedPromptSent = true;
      for (const child of this.discoverChildren(descriptor)) this.restoreDescriptor(child, false);
      if (descriptor.terminal) this.converge(descriptor);
      else this.attachWatchers(descriptor);
      return [];
    }
    descriptor.announcedSessionId = void 0;
    descriptor.dispatchedPromptSent = false;
    let raw = Buffer.alloc(0);
    if (descriptor.sessionFile) {
      try {
        raw = readFileSync5(descriptor.sessionFile);
      } catch {
      }
    }
    const end = raw.lastIndexOf(10) + 1;
    descriptor.offset = end;
    descriptor.partial = Buffer.alloc(0);
    descriptor.startAtEnd = false;
    descriptor.skipFirstUser = end === 0;
    descriptor.ids = new MessageIds(`pi-acp:sub:${descriptor.agentId}`);
    const updates = [];
    this.ensureDeclared(descriptor, (update) => updates.push(update));
    this.emitDispatchMessageIfReady(descriptor, (update) => updates.push(update));
    const replayedChildren = /* @__PURE__ */ new Set();
    const history = translateChildHistory(
      { ...descriptor, state: null },
      descriptor.parentToolCallId,
      raw.subarray(0, end).toString("utf8"),
      descriptor.ids,
      true,
      (firstText) => {
        if (descriptor.dispatchedPromptSent) return [];
        descriptor.dispatchedPrompt = firstText;
        const emitted = [];
        this.emitDispatchMessageIfReady(descriptor, (update) => emitted.push(update));
        return emitted;
      },
      (message) => {
        const child = this.nestedToolResult(descriptor, message, replayedChildren);
        if (!child) return void 0;
        replayedChildren.add(child.agentId);
        return { child, updates: this.restoreDescriptor(child, true) };
      }
    );
    updates.push(...history.updates);
    descriptor.lastText = history.lastText;
    for (const child of this.discoverChildren(descriptor, replayedChildren)) {
      updates.push(...this.restoreDescriptor(child, true));
    }
    if (descriptor.terminal) {
      descriptor.resultMessageSentRun = 0;
      updates.push(...this.converge(descriptor));
    } else {
      this.attachWatchers(descriptor);
    }
    return updates;
  }
  nestedToolResult(parent, message, replayed) {
    if (message.toolName !== "Agent" || !parent.sessionFile || parent.depth >= MAX_SUBAGENT_DEPTH) return null;
    const details = subagentDetailsFromResult(message);
    if (!details || replayed?.has(details.agentId)) return null;
    const nestedScope = subagentScope(parent.sessionFile);
    if (!nestedScope) return null;
    return this.upsertChildInScope({
      map: parent.children,
      scope: nestedScope,
      agentId: details.agentId,
      parentSessionId: parent.sessionId,
      parentToolCallId: text2(message.toolCallId),
      depth: parent.depth + 1,
      details
    });
  }
  canCancel(descriptor) {
    return !descriptor.terminal && !descriptor.converged && !isTerminalSubagentState(descriptor.metaState) && descriptor.backend !== "herdr";
  }
  childBackgroundWork(descriptor) {
    const items = [];
    for (const child of descriptor.children.values()) {
      if (!child.foreground && !child.converged) items.push({ type: "subagent", sessionId: child.sessionId });
    }
    if (items.length > 0) descriptor.reportedChildBackground = true;
    return items;
  }
  stateSnapshot(descriptor) {
    const background = this.childBackgroundWork(descriptor);
    const bgField = descriptor.reportedChildBackground ? { background } : {};
    if (!descriptor.converged && !descriptor.terminal && !isTerminalSubagentState(descriptor.metaState)) {
      return { state: "running", ...bgField };
    }
    return {
      state: "idle",
      ...descriptor.finalStopReason ? { stopReason: descriptor.finalStopReason } : {},
      ...descriptor.finalError ? { error: descriptor.finalError } : {},
      ...bgField
    };
  }
  subagentTitle(descriptor) {
    return descriptor.name || descriptor.definitionName || descriptor.agentId;
  }
  subagentMeta(descriptor) {
    const meta = { agentId: descriptor.agentId };
    if (descriptor.kind) meta.kind = descriptor.kind;
    if (descriptor.definitionName) meta.definitionName = descriptor.definitionName;
    if (descriptor.workflowRunId) meta.workflowRunId = descriptor.workflowRunId;
    if (descriptor.worktree) meta.worktree = descriptor.worktree;
    return meta;
  }
  buildSubagentUpdate(descriptor, opts = {}) {
    const { state, background } = this.stateSnapshot(descriptor);
    const cwd = descriptor.cwd && isAbsolute2(descriptor.cwd) ? descriptor.cwd : void 0;
    const capabilities2 = this.canCancel(descriptor) ? { cancel: {} } : {};
    return {
      type: "subagent",
      sessionId: descriptor.sessionId,
      title: this.subagentTitle(descriptor),
      ...descriptor.description ? { description: descriptor.description } : {},
      ...cwd ? { cwd } : {},
      capabilities: capabilities2,
      state,
      ...opts.stopReason ? { stopReason: opts.stopReason } : {},
      ...opts.stopReason === "error" && opts.error ? { error: opts.error } : {},
      ...background ? { background } : {},
      _meta: this.subagentMeta(descriptor),
      ...descriptor.parentSessionId !== this.rootSessionId ? { targetSessionId: descriptor.parentSessionId } : {}
    };
  }
  ensureDeclared(descriptor, emitFn) {
    const cwd = descriptor.cwd && isAbsolute2(descriptor.cwd) ? descriptor.cwd : "";
    const signature = JSON.stringify([
      descriptor.sessionId,
      this.subagentTitle(descriptor),
      descriptor.description ?? "",
      cwd,
      this.canCancel(descriptor),
      descriptor.worktree?.path ?? ""
    ]);
    if (descriptor.announcedSessionId === descriptor.sessionId && descriptor.lastDeclaredSignature === signature) return;
    const sessionIdChanged = descriptor.announcedSessionId !== void 0 && descriptor.announcedSessionId !== descriptor.sessionId;
    descriptor.announcedSessionId = descriptor.sessionId;
    descriptor.lastDeclaredSignature = signature;
    emitFn(this.buildSubagentUpdate(descriptor));
    if (sessionIdChanged && descriptor.parentToolCallId && !descriptor.workflowRunId) {
      emitFn({
        type: "tool_call_update",
        toolCallId: descriptor.parentToolCallId,
        sessionId: descriptor.sessionId,
        content: descriptor.parentContent,
        _meta: parentSubagentMeta(descriptor.agentId, descriptor.sessionId),
        ...descriptor.parentSessionId !== this.rootSessionId ? { targetSessionId: descriptor.parentSessionId } : {}
      });
      descriptor.parentContent = void 0;
    }
  }
  emitDispatchMessageIfReady(descriptor, emitFn) {
    if (descriptor.dispatchedPromptSent || !descriptor.dispatchedPrompt) return;
    descriptor.dispatchedPromptSent = true;
    const dispatchId = descriptor.workflowRunId ? `${descriptor.parentToolCallId}:${descriptor.agentId}` : descriptor.parentToolCallId ?? descriptor.agentId;
    const baseId = `pi-acp:sm:dispatch:${dispatchId}`;
    for (const update of this.sessionMessagePair(
      descriptor.parentSessionId,
      descriptor.sessionId,
      descriptor.dispatchedPrompt,
      baseId,
      descriptor
    )) emitFn(update);
  }
  sessionMessagePair(senderSessionId, recipientSessionId, contentText, baseId, descriptor) {
    const outId = `${baseId}:out`;
    const inId = `${baseId}:in`;
    const childMeta = scopeMeta(descriptor.parentToolCallId, descriptor.agentId, descriptor.sessionId);
    const content = [{ type: "text", text: contentText }];
    const senderTarget = senderSessionId !== this.rootSessionId ? { targetSessionId: senderSessionId } : {};
    const recipientTarget = recipientSessionId !== this.rootSessionId ? { targetSessionId: recipientSessionId } : {};
    const senderMeta = senderSessionId === descriptor.sessionId ? { _meta: childMeta } : {};
    const recipientMeta = recipientSessionId === descriptor.sessionId ? { _meta: childMeta } : {};
    return [
      {
        type: "session_message",
        messageId: outId,
        senderSessionId,
        recipientSessionId,
        recipientMessageId: inId,
        content,
        ...senderTarget,
        ...senderMeta
      },
      {
        type: "session_message",
        messageId: inId,
        senderSessionId,
        recipientSessionId,
        senderMessageId: outId,
        content,
        ...recipientTarget,
        ...recipientMeta
      }
    ];
  }
  attachWatchers(descriptor) {
    if (descriptor.timer || descriptor.converged || this.disposed) return;
    const watchSafely = (file, callback) => {
      if (!existsSync3(file)) return void 0;
      try {
        return watch(file, { persistent: false }, callback);
      } catch {
        return void 0;
      }
    };
    const refresh = () => this.poll(descriptor);
    if (descriptor.sessionFile) descriptor.watcher = watchSafely(descriptor.sessionFile, refresh);
    descriptor.metaWatcher = watchSafely(descriptor.metaFile, refresh);
    descriptor.timer = setInterval(refresh, POLL_MS);
    descriptor.timer.unref?.();
  }
  pollWorkflow(tracker) {
    if (this.disposed || tracker.finished || this.isReplaying()) return;
    if (!noLinksWithin(tracker.scope.root, tracker.agentsDir)) {
      if (tracker.timer) clearInterval(tracker.timer);
      tracker.timer = void 0;
      tracker.finished = true;
      return;
    }
    for (const agentId of listMetaAgentIds(tracker.scope)) {
      const existing = tracker.children.get(agentId);
      const descriptor = existing ?? this.upsertChildInScope({
        map: tracker.children,
        scope: tracker.scope,
        agentId,
        parentSessionId: this.rootSessionId,
        parentToolCallId: tracker.parentToolCallId,
        depth: 1,
        workflowRunId: tracker.runId
      });
      if (!descriptor) continue;
      if (!existing) tracker.backgroundChanged = true;
      this.ensureDeclared(descriptor, (update) => this.emit(update));
      this.attachWatchers(descriptor);
      this.poll(descriptor);
    }
    const wfState = readWorkflowState(tracker.runFile, tracker.scope);
    if (wfState && TERMINAL_WORKFLOW_STATES.has(wfState)) {
      for (const child of tracker.children.values()) {
        if (child.converged || existsSync3(child.metaFile)) continue;
        child.terminal = true;
        child.resultStatus = "failed";
        this.poll(child);
      }
      if ([...tracker.children.values()].every((child) => child.converged)) {
        tracker.finished = true;
        if (tracker.timer) clearInterval(tracker.timer);
        tracker.timer = void 0;
      }
    }
    if (tracker.backgroundChanged) {
      tracker.backgroundChanged = false;
      this.onBackgroundFinished();
    }
  }
  poll(descriptor) {
    if (this.disposed || descriptor.converged || this.isReplaying()) return;
    const scope = descriptor.scope;
    if (!noLinksWithin(scope.root, descriptor.metaFile) || descriptor.sessionFile && !noLinksWithin(scope.root, descriptor.sessionFile)) {
      this.stopWatchers(descriptor);
      descriptor.converged = true;
      return;
    }
    const meta = readMeta(descriptor.metaFile, descriptor.agentId, scope);
    if (meta) {
      if (meta.state) descriptor.metaState = meta.state;
      if (meta.error) descriptor.error = meta.error;
      if (meta.name) descriptor.name = meta.name;
      if (meta.definitionName) descriptor.definitionName = meta.definitionName;
      if (meta.description) descriptor.description = meta.description;
      if (meta.cwd && !descriptor.cwd) descriptor.cwd = meta.cwd;
      if (meta.model) descriptor.model = meta.model;
      if (meta.thinkingLevel) descriptor.thinkingLevel = meta.thinkingLevel;
      if (meta.kind) descriptor.kind = meta.kind;
      if (meta.backend) descriptor.backend = meta.backend;
      if (meta.worktree) descriptor.worktree = meta.worktree;
      descriptor.runId ??= meta.runId;
      if (meta.stoppedByUser || meta.cancelledByParent) descriptor.cancelled = true;
      if (meta.sessionFile && !descriptor.sessionFile) {
        const child = validatedChildFile(scope, meta.sessionFile);
        if (child) {
          descriptor.sessionFile = child.file;
          descriptor.sessionId = child.sessionId;
          const cwd = readPiSessionFileHeader(child.file)?.cwd;
          if (cwd) descriptor.cwd = cwd;
          if (!descriptor.watcher && existsSync3(child.file)) {
            try {
              descriptor.watcher = watch(child.file, { persistent: false }, () => this.poll(descriptor));
            } catch {
            }
          }
        }
      }
      if (isTerminalSubagentState(meta.state)) descriptor.terminal = true;
    }
    this.ensureDeclared(descriptor, (update) => this.emit(update));
    this.emitDispatchMessageIfReady(descriptor, (update) => this.emit(update));
    if (descriptor.sessionFile && existsSync3(descriptor.sessionFile)) {
      const header = readPiSessionFileHeader(descriptor.sessionFile);
      if (!header || header.sessionId !== descriptor.sessionId) return;
      if (!descriptor.watcher) {
        try {
          descriptor.watcher = watch(descriptor.sessionFile, { persistent: false }, () => this.poll(descriptor));
        } catch {
        }
      }
      if (header.cwd !== descriptor.cwd) {
        descriptor.cwd = header.cwd;
        this.ensureDeclared(descriptor, (update) => this.emit(update));
      }
      if (descriptor.startAtEnd) {
        try {
          descriptor.offset = statSync3(descriptor.sessionFile).size;
        } catch {
          return;
        }
        descriptor.startAtEnd = false;
        descriptor.skipFirstUser = false;
      }
      this.drain(descriptor);
      for (const child of this.discoverChildren(descriptor)) {
        this.attachWatchers(child);
        this.poll(child);
      }
    }
    if (descriptor.terminal && !this.isReplaying()) {
      for (const child of descriptor.children.values()) this.poll(child);
      for (const update of this.converge(descriptor)) this.emit(update);
      if (!descriptor.foreground && descriptor.parentSessionId === this.rootSessionId) {
        const tracker = descriptor.workflowRunId && this.workflows.get(descriptor.workflowRunId);
        if (tracker && !tracker.finished) tracker.backgroundChanged = true;
        else this.onBackgroundFinished();
      }
    }
  }
  *discoverChildren(parent, replayed) {
    const depth = (parent?.depth ?? 0) + 1;
    if (depth > MAX_SUBAGENT_DEPTH) return;
    const scope = subagentScope(parent ? parent.sessionFile : this.parentSessionFile);
    if (!scope) return;
    const map = parent ? parent.children : this.children;
    for (const agentId of listMetaAgentIds(scope)) {
      if ((replayed ?? map).has(agentId)) continue;
      const child = this.upsertChildInScope({
        map,
        scope,
        agentId,
        depth,
        parentSessionId: parent?.sessionId ?? this.rootSessionId
      });
      if (child) yield child;
    }
  }
  drain(descriptor) {
    if (!descriptor.sessionFile) return;
    for (; ; ) {
      let size = 0;
      try {
        size = statSync3(descriptor.sessionFile).size;
      } catch {
        return;
      }
      const consumed = descriptor.offset;
      if (size < consumed + descriptor.partial.length) {
        descriptor.offset = 0;
        descriptor.partial = Buffer.alloc(0);
        descriptor.ids = new MessageIds(`pi-acp:sub:${descriptor.agentId}`);
        descriptor.skipFirstUser = true;
        continue;
      }
      const readFrom = consumed + descriptor.partial.length;
      if (size <= readFrom) return;
      let chunk;
      try {
        const fd = openSync3(descriptor.sessionFile, "r");
        try {
          const buf = Buffer.alloc(Math.min(size - readFrom, 256 * 1024));
          const n = readSync(fd, buf, 0, buf.length, readFrom);
          chunk = buf.subarray(0, n);
        } finally {
          closeSync3(fd);
        }
      } catch {
        return;
      }
      if (!chunk.length) return;
      const combined = Buffer.concat([descriptor.partial, chunk]);
      const lastNewline = combined.lastIndexOf(10);
      if (lastNewline < 0) {
        descriptor.partial = combined;
        if (readFrom + chunk.length < size) continue;
        return;
      }
      const body = combined.subarray(0, lastNewline + 1).toString("utf8");
      const tail = combined.subarray(lastNewline + 1);
      descriptor.offset = consumed + combined.length - tail.length;
      descriptor.partial = Buffer.from(tail);
      this.consume(descriptor, body);
      if (descriptor.partial.length === 0 && size <= descriptor.offset) return;
    }
  }
  consume(descriptor, body) {
    const meta = scopeMeta(descriptor.parentToolCallId, descriptor.agentId, descriptor.sessionId);
    for (const line of body.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      const message = entryMessage(entry);
      if (!message) continue;
      if (descriptor.skipFirstUser && message.role === "user") {
        descriptor.skipFirstUser = false;
        const firstText = normalizePiMessageText(message.content);
        if (firstText && !descriptor.dispatchedPromptSent) {
          descriptor.dispatchedPrompt = firstText;
          this.emitDispatchMessageIfReady(descriptor, (update) => this.emit(update));
        }
        continue;
      }
      descriptor.skipFirstUser = false;
      const nested = message.role === "toolResult" ? this.nestedToolResult(descriptor, message) : null;
      if (nested) this.ensureDeclared(nested, (update) => this.emit(update));
      const updates = piMessageToUpdates(message, {
        nextMessageId: () => descriptor.ids.next(message),
        richToolContent: (result) => toolResultToContent(result),
        cwd: descriptor.cwd
      });
      for (const update of updates) {
        if (update.type === "agent_message_chunk") {
          const part = update.content;
          if (part.type === "text") descriptor.lastText = part.text;
        }
        this.emit({ ...withChildSession(update, nested), targetSessionId: descriptor.sessionId, _meta: meta });
      }
      if (nested) {
        this.emitDispatchMessageIfReady(nested, (update) => this.emit(update));
        this.attachWatchers(nested);
        this.poll(nested);
      }
    }
  }
  converge(descriptor) {
    if (descriptor.converged || this.disposed) return [];
    descriptor.converged = true;
    descriptor.parentContent = void 0;
    this.stopWatchers(descriptor);
    const meta = scopeMeta(descriptor.parentToolCallId, descriptor.agentId, descriptor.sessionId);
    const metaState = isTerminalSubagentState(descriptor.metaState) ? descriptor.metaState : null;
    const state = metaState ?? descriptor.resultStatus ?? descriptor.metaState ?? "completed";
    const completed = state === "completed";
    const cancelled = state === "stopped" && descriptor.cancelled;
    const stopReason = cancelled ? "cancelled" : completed ? "end_turn" : "error";
    const errorMessage2 = stopReason === "error" ? descriptor.error || (state === "stopped" ? "Subagent stopped" : "Subagent failed") : void 0;
    const error2 = errorMessage2 ? { code: -32603, message: errorMessage2 } : void 0;
    descriptor.finalStopReason = stopReason;
    descriptor.finalError = error2;
    const updates = [];
    const output2 = completed ? descriptor.lastText.trim() : descriptor.error || descriptor.lastText.trim() || (cancelled ? "Cancelled" : state === "stopped" ? "Stopped" : "Failed");
    if (output2 && descriptor.resultMessageSentRun < descriptor.runSeq) {
      descriptor.resultMessageSentRun = descriptor.runSeq;
      updates.push(...this.sessionMessagePair(
        descriptor.sessionId,
        descriptor.parentSessionId,
        output2,
        `pi-acp:sm:result:${descriptor.agentId}:${descriptor.runId ?? descriptor.runSeq}`,
        descriptor
      ));
    }
    const childBg = this.childBackgroundWork(descriptor);
    updates.push(
      // Native v2 state snapshot on the child association (mirrors its final state & clears cancel capability).
      this.buildSubagentUpdate(descriptor, { stopReason, error: error2 }),
      {
        type: "turn_state",
        state: "idle",
        stopReason,
        ...error2 ? { error: error2 } : {},
        ...descriptor.reportedChildBackground ? { background: childBg } : {},
        targetSessionId: descriptor.sessionId,
        _meta: meta
      }
    );
    if (descriptor.foreground || descriptor.workflowRunId || !descriptor.parentToolCallId) return updates;
    const cardOutput = output2 || (completed ? "Completed" : cancelled ? "Cancelled" : state === "stopped" ? "Stopped" : "Failed");
    updates.push({
      type: "tool_call_update",
      toolCallId: descriptor.parentToolCallId,
      status: completed ? "completed" : "failed",
      sessionId: descriptor.sessionId,
      ...cardOutput ? { content: [{ type: "content", content: { type: "text", text: cardOutput } }] } : {},
      rawOutput: cardOutput,
      _meta: parentSubagentMeta(descriptor.agentId, descriptor.sessionId),
      ...descriptor.parentSessionId !== this.rootSessionId ? { targetSessionId: descriptor.parentSessionId } : {}
    });
    return updates;
  }
  stopWatchers(descriptor) {
    descriptor.watcher?.close();
    descriptor.watcher = void 0;
    descriptor.metaWatcher?.close();
    descriptor.metaWatcher = void 0;
    if (descriptor.timer) clearInterval(descriptor.timer);
    descriptor.timer = void 0;
  }
  allRootDescriptors() {
    const out = [...this.children.values()];
    for (const tracker of this.workflows.values()) out.push(...tracker.children.values());
    return out;
  }
  findDescriptor(predicate) {
    const queue = this.allRootDescriptors();
    while (queue.length) {
      const current = queue.shift();
      if (predicate(current)) return current;
      for (const child of current.children.values()) queue.push(child);
    }
    return null;
  }
  findBySessionId(sessionId) {
    return this.findDescriptor((descriptor) => descriptor.sessionId === sessionId);
  }
  findByAgentId(agentId) {
    return this.findDescriptor((descriptor) => descriptor.agentId === agentId);
  }
  findByName(name) {
    return this.findDescriptor((descriptor) => descriptor.name === name);
  }
};

// src/acp/core/session.ts
function record4(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : void 0;
}
function toUsageUpdate(stats) {
  const used = stats?.contextUsage?.tokens;
  const size = stats?.contextUsage?.contextWindow;
  if (typeof used !== "number" || !Number.isSafeInteger(used) || used < 0) return null;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0) return null;
  return { type: "usage_update", used, size };
}
function contextTokens(stats) {
  const tokens = stats?.contextUsage?.tokens;
  return typeof tokens === "number" && Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : null;
}
function deriveTurnUsage(pre, post) {
  const before = contextTokens(pre);
  const after = contextTokens(post);
  if (before === null || after === null || after < before) return null;
  return { totalTokens: after, inputTokens: before, outputTokens: after - before };
}
var KEEPALIVE_DEFAULT_INTERVAL_MS = 75e3;
var CANCEL_SETTLE_TIMEOUT_MS = 1e4;
function keepaliveIntervalMs() {
  const raw = Number(process.env.PI_ACP_KEEPALIVE_MS);
  if (!Number.isFinite(raw) || raw < 0) return KEEPALIVE_DEFAULT_INTERVAL_MS;
  return raw;
}
var PiAcpSession = class {
  sessionId;
  piSessionId;
  cwd;
  mcpServers;
  mcpInjection;
  clientCapabilities;
  startupInfo = null;
  startupInfoSent = false;
  initialTitlePending;
  lastPublishedTitle;
  titleUpdateQueue = Promise.resolve();
  proc;
  conn;
  fileCommands;
  subagents;
  // Used to map abort semantics to ACP stopReason.
  // Applies to the currently running turn.
  cancelRequested = false;
  // Current in-flight turn (if any). Additional prompts are queued.
  pendingTurn = null;
  turnQueue = [];
  seenCustomEntries = /* @__PURE__ */ new Set();
  interactions = new AbortController();
  messageIds = new MessageIds();
  activeMessageId;
  activeMessageKey;
  activeCompactionId;
  compactionVersion = 0;
  manualCompaction = false;
  compactionCancelled = false;
  // pi can emit multiple `turn_end` and `agent_end` events for a single user prompt
  // when retry, compaction, or queued continuations run. The session-level prompt
  // completes only when `agent_settled` is emitted.
  inAgentLoop = false;
  tools;
  pendingToolArgs = /* @__PURE__ */ new Map();
  hasReportedBackground = false;
  // Ensure `session/update` notifications are sent in order and can be awaited
  // before completing a `session/prompt` request.
  lastEmit = Promise.resolve();
  replaying = false;
  replayFinished = Promise.resolve();
  finishReplay;
  replayEvents = [];
  disposed = false;
  disposalReason;
  unsubscribe;
  keepaliveTimer = null;
  lastUpdateSentAt = Date.now();
  constructor(opts) {
    this.sessionId = this.piSessionId = opts.sessionId;
    this.cwd = opts.cwd;
    this.mcpServers = opts.mcpServers;
    this.mcpInjection = opts.mcpInjection ?? null;
    this.clientCapabilities = opts.clientCapabilities ?? {};
    this.proc = opts.proc;
    this.conn = opts.conn;
    this.fileCommands = opts.fileCommands ?? [];
    this.initialTitlePending = opts.autoTitle ?? false;
    this.subagents = new SubagentBridge({
      parentSessionId: this.sessionId,
      parentSessionFile: opts.sessionFile ?? null,
      parentCwd: this.cwd,
      emit: (update) => this.emit(update),
      isReplaying: () => this.replaying,
      onCancelSubagent: opts.onCancelSubagent,
      onBackgroundFinished: () => {
        this.hasReportedBackground = true;
        this.emit({
          type: "turn_state",
          state: this.isTurnActive() ? "running" : "idle",
          background: this.backgroundWork()
        });
      }
    });
    this.tools = new ToolCallProjector({
      emit: (update) => this.emit(this.subagents.linkToolUpdate(update)),
      cwd: this.cwd
    });
    this.unsubscribe = this.proc.onEvent((ev) => {
      if (!this.disposed) this.handlePiEvent(ev);
    });
  }
  isTurnActive() {
    return !this.disposed && (this.isExecutionBusy() || this.turnQueue.length > 0);
  }
  isExecutionBusy() {
    return this.pendingTurn !== null || this.inAgentLoop || this.activeCompactionId !== void 0 || this.manualCompaction;
  }
  isDisposed() {
    return this.disposed;
  }
  seedMessageIds(messages) {
    this.messageIds.seed(messages);
  }
  messageIdForReplay(message) {
    return this.messageIds.next(message);
  }
  async compact(customInstructions, signal) {
    if (signal?.aborted) return { cancelled: true };
    if (this.disposed) throw AgentError.invalidParams("Session is closed");
    if (this.isTurnActive()) throw AgentError.invalidParams("Cannot compact while a prompt is active");
    const abort = () => {
      void this.proc.abort().catch(() => {
      });
    };
    signal?.addEventListener("abort", abort, { once: true });
    this.manualCompaction = true;
    this.cancelRequested = false;
    const version2 = this.compactionVersion;
    this.handlePiEvent({ type: "compaction_start", reason: "manual" });
    this.ensureKeepalive();
    try {
      const result = await this.proc.compact(customInstructions);
      if (this.compactionVersion === version2)
        this.handlePiEvent({ type: "compaction_end", reason: "manual", result, aborted: signal?.aborted === true });
      await this.flushEmits();
      return this.cancelledLike(signal) ? { cancelled: true } : { cancelled: false, result };
    } catch (error2) {
      if (this.compactionVersion === version2) {
        this.handlePiEvent({
          type: "compaction_end",
          reason: "manual",
          aborted: signal?.aborted === true || this.cancelRequested || this.disposalReason === "cancelled",
          errorMessage: error2 instanceof Error ? error2.message : String(error2)
        });
      }
      await this.flushEmits();
      if (this.cancelledLike(signal)) return { cancelled: true };
      throw error2;
    } finally {
      signal?.removeEventListener("abort", abort);
      this.manualCompaction = false;
      this.startNextTurn();
    }
  }
  dispose(reason = "cancelled") {
    if (this.disposed) return;
    if (this.activeCompactionId && this.clientCapabilities.session?.compaction != null) {
      this.emit({
        type: "compaction_update",
        compactionId: this.activeCompactionId,
        status: reason === "cancelled" ? "cancelled" : "failed"
      });
      this.activeCompactionId = void 0;
    }
    this.tools.failOutstanding(reason === "cancelled" ? "Session closed." : "Pi process stopped.");
    this.disposed = true;
    this.disposalReason = reason;
    this.pendingToolArgs.clear();
    this.subagents.dispose();
    this.stopKeepalive();
    this.interactions.abort();
    this.unsubscribe?.();
    const turn = this.pendingTurn;
    clearTimeout(turn?.lonewolf?.deadline);
    clearTimeout(turn?.deferred?.deadline);
    clearTimeout(turn?.cancelDeadline);
    this.pendingTurn = null;
    const queued = this.turnQueue.splice(0);
    void this.flushEmits().then(() => {
      turn?.resolve(reason);
      for (const item of queued) item.resolve(reason);
    });
    this.proc.dispose();
    this.mcpInjection?.cleanup();
  }
  setStartupInfo(text3) {
    this.startupInfo = text3;
    this.startupInfoSent = false;
  }
  /** Surface a fallback that happened before the ACP session existed (e.g. skipped MCP servers). */
  emitMcpInjectionDegraded() {
    if (!this.mcpInjection?.degraded) return;
    this.emitNotice(
      `MCP injection degraded (${this.mcpInjection.serverNames.length} client server(s)): ${this.mcpInjection.warnings.join("; ")}`,
      "warning"
    );
  }
  /**
   * Best-effort attempt to send startup info outside of a prompt turn.
   * Some clients (e.g. Zed) may only render agent messages once the UI is ready;
   * callers can invoke this shortly after session/new returns.
   */
  sendStartupInfoIfPending() {
    if (this.startupInfoSent || !this.startupInfo) return;
    this.startupInfoSent = true;
    this.emit({
      type: "agent_message_chunk",
      content: { type: "text", text: this.startupInfo }
    });
  }
  async prompt(message, images = [], title, signal, acp) {
    if (this.disposed || signal?.aborted) return "cancelled";
    const expandedMessage = expandSlashCommand(message, this.fileCommands);
    let queued;
    const abort = () => {
      if (this.pendingTurn?.queued === queued) {
        this.cancelRequested = true;
        this.interactions.abort();
        this.tools.failOutstanding("Cancelled.");
        void this.abortTurn().catch(() => {
        });
      } else {
        const index = this.turnQueue.indexOf(queued);
        if (index < 0) return;
        this.turnQueue.splice(index, 1);
        queued.resolve("cancelled");
        this.emitQueueState(Boolean(this.pendingTurn));
      }
    };
    const turnPromise = new Promise((resolve8, reject) => {
      queued = { message: expandedMessage, images, title, resolve: resolve8, reject, acp };
      signal?.addEventListener("abort", abort, { once: true });
      if (this.isExecutionBusy()) {
        this.turnQueue.push(queued);
        this.ensureKeepalive();
        this.emitNotice(`Queued message (position ${this.turnQueue.length}).`);
        this.emitQueueState(true);
        return;
      }
      this.startTurn(queued);
    });
    try {
      return await turnPromise;
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  }
  async cancel() {
    this.cancelRequested = true;
    this.interactions.abort();
    this.tools.failOutstanding("Cancelled.");
    if (this.turnQueue.length) {
      const queued = this.turnQueue.splice(0, this.turnQueue.length);
      for (const t of queued) t.resolve("cancelled");
      this.emitQueueState(Boolean(this.pendingTurn));
    }
    await this.abortTurn();
  }
  armCancelDeadline(turn) {
    if (!turn || turn.cancelDeadline) return;
    turn.cancelDeadline = setTimeout(() => {
      if (this.pendingTurn === turn && !turn.completing) {
        process.stderr.write(`[pi-acp] session ${this.sessionId}: cancel timed out waiting for agent_settled; terminating Pi process
`);
        this.dispose("cancelled");
      }
    }, CANCEL_SETTLE_TIMEOUT_MS).unref();
  }
  async abortTurn() {
    this.armCancelDeadline(this.pendingTurn);
    const gate = this.pendingTurn?.lonewolf;
    const revoke = gate && this.proc.prompt(`/lonewolf cancel-submission ${gate.chainId} ${gate.chainIndex} ${gate.u1}`, [], 5e3);
    await Promise.all([revoke, this.proc.abort(), this.pendingTurn?.checkingSession]);
  }
  wasCancelRequested() {
    return this.cancelRequested;
  }
  async setSessionName(name) {
    this.initialTitlePending = false;
    return this.enqueueTitleUpdate(async () => {
      await this.proc.setSessionName(name);
      await this.publishTitle(name);
    });
  }
  enqueueTitleUpdate(update) {
    const result = this.titleUpdateQueue.then(update);
    this.titleUpdateQueue = result.catch(() => {
    });
    return result;
  }
  publishTitle(title, updatedAt = (/* @__PURE__ */ new Date()).toISOString()) {
    if (this.lastPublishedTitle === title) return this.lastEmit;
    this.lastPublishedTitle = title;
    this.emit({
      type: "session_info_update",
      title,
      ...updatedAt ? { updatedAt } : {}
    });
    return this.lastEmit;
  }
  async maybeAutoTitle(title) {
    if (!this.initialTitlePending || !title) return;
    this.initialTitlePending = false;
    try {
      await this.enqueueTitleUpdate(async () => {
        const state = await this.proc.getState();
        const currentTitle = typeof state?.sessionName === "string" ? state.sessionName.trim() : "";
        if (currentTitle) {
          this.publishTitle(currentTitle);
          return;
        }
        if (this.lastPublishedTitle) return;
        await this.proc.setSessionName(title);
        this.publishTitle(title);
      });
    } catch {
    }
  }
  beginReplay() {
    if (this.replaying) return;
    this.replaying = true;
    this.replayFinished = new Promise((resolve8) => {
      this.finishReplay = resolve8;
    });
  }
  waitForReplay() {
    return this.replayFinished;
  }
  backgroundWork() {
    const items = this.subagents.backgroundWork();
    if (items.length > 0) this.hasReportedBackground = true;
    return items;
  }
  /** Once a session has reported background work, every subsequent state_update carries the snapshot (including `[]`). */
  backgroundSnapshot() {
    const items = this.backgroundWork();
    return this.hasReportedBackground ? { background: items } : {};
  }
  getSubagentInfo(sessionId) {
    return this.subagents.getSubagentInfo(sessionId);
  }
  cancelSubagent(sessionId) {
    return this.subagents.cancelSubagent(sessionId);
  }
  backgroundDeclarations() {
    return this.subagents.backgroundDeclarations();
  }
  replayMessage(message) {
    return piMessageToUpdates(message, {
      resetContent: true,
      nextMessageId: (item) => this.messageIdForReplay(item),
      richToolContent: (result) => toolResultToContent(result),
      cwd: this.cwd
    }).map((update) => this.subagents.linkToolUpdate(update));
  }
  restoreSavedSubagents() {
    this.subagents.restoreSavedSubagents();
  }
  replaySubagent(parentToolCallId, result, includeHistory = true) {
    return this.subagents.replay(parentToolCallId, result, includeHistory);
  }
  replayWorkflow(parentToolCallId, result, includeHistory = true) {
    return this.subagents.replayWorkflow(parentToolCallId, result, includeHistory);
  }
  async endReplay() {
    this.replaying = false;
    for (const update of this.replayEvents.splice(0)) this.emit(update);
    await this.flushEmits();
    this.finishReplay?.();
    this.finishReplay = void 0;
  }
  emit(update, targetSessionId) {
    if (this.disposed) return;
    const routed = targetSessionId && targetSessionId !== this.sessionId && !update.targetSessionId ? { ...update, targetSessionId } : update;
    if (this.replaying) {
      this.replayEvents.push(routed);
      return;
    }
    this.lastUpdateSentAt = Date.now();
    this.lastEmit = this.lastEmit.then(
      () => this.conn.sessionUpdate({
        sessionId: this.sessionId,
        update: routed
      })
    ).catch(() => {
    });
  }
  async flushEmits() {
    await this.lastEmit;
  }
  /**
   * Best-effort: publish the real pi context-window occupancy as ACP `usage_update`.
   * Queued updates are flushed even when the stats query fails or times out, so callers
   * can await this before resolving `session/prompt`.
   */
  async publishContextUsage() {
    let stats = null;
    try {
      if (typeof this.proc.getSessionStats === "function") {
        stats = await this.proc.getSessionStats(SESSION_STATS_TIMEOUT_MS);
        const update = toUsageUpdate(stats);
        if (update) this.emit(update);
      }
    } catch {
    }
    await this.flushEmits();
    return stats;
  }
  handleLonewolfCheckpoint(entry) {
    const turn = this.pendingTurn;
    if (!turn || turn.completing || entry?.type !== "custom") return;
    const data = record4(entry.data);
    const chainIndex = data?.chainIndex;
    const chainId = data?.chainId;
    if (typeof chainIndex !== "number" || !Number.isInteger(chainIndex) || chainIndex < 1 || typeof chainId !== "string" || !/^[a-z0-9-]+$/.test(chainId)) return;
    if (entry.customType === "pi-tachikoma:lonewolf-deferred" && data?.sessionId === this.piSessionId) {
      const key = `deferred:${this.piSessionId}:${entry.id}`;
      if (turn.lonewolf || typeof entry.id !== "string" || this.seenCustomEntries.has(key)) return;
      this.seenCustomEntries.add(key);
      turn.deferred = { chainId, chainIndex };
      return;
    }
    const stage = record4(data?.enhancement);
    if (entry.customType !== "pi-tachikoma:lonewolf-state" || !data?.enabled || !stage) return;
    const { phase, u1, sessionId } = stage;
    const gate = turn.lonewolf;
    if (!gate) {
      if (turn.enhancement || data.phase !== "running" || phase !== "enhancing" || turn.firstUserTimestamp === void 0 || stage.u1Timestamp !== turn.firstUserTimestamp || typeof sessionId !== "string" || !sessionId || typeof u1 !== "string" || !/^[\w-]+$/.test(u1)) return;
      if (turn.deferred && (turn.deferred.chainId !== chainId || turn.deferred.chainIndex !== chainIndex)) return;
      const key = `lonewolf:${sessionId}:${chainId}:${chainIndex}:${u1}`;
      if (this.seenCustomEntries.has(key)) return;
      if (sessionId !== this.piSessionId) {
        turn.checkingSession = this.proc.getState(SESSION_STATS_TIMEOUT_MS).catch(() => null).then((state) => {
          turn.checkingSession = void 0;
          if (this.pendingTurn !== turn) return;
          if (!state) return this.dispose("error");
          if (record4(state)?.sessionId !== sessionId) return;
          this.piSessionId = sessionId;
          this.handleLonewolfCheckpoint(entry);
        });
        return;
      }
      this.seenCustomEntries.add(key);
      turn.deferred = void 0;
      turn.enhancement = "active";
      turn.lonewolf = { chainId, chainIndex, u1, submitting: false };
      if (this.cancelRequested) void this.abortTurn().catch(() => {
      });
      return;
    }
    if (sessionId !== this.piSessionId || gate.chainId !== chainId || gate.chainIndex !== chainIndex || gate.u1 !== u1) return;
    const handoff = data.phase === "handoff_required" || data.phase === "handoff_ready";
    if (!handoff && phase === "submitting") {
      gate.submitting = true;
      return;
    }
    if (!handoff && phase === "executing" && gate.submitting && typeof stage.u2 === "string" && stage.u2 !== u1) {
      turn.settled = false;
    } else if (!handoff && (phase === "cancelled" || phase === "submission_unconfirmed")) {
      turn.enhancement = phase === "cancelled" ? "cancelled" : "error";
      turn.outcome = turn.enhancement;
      turn.errorMessage = "Lonewolf submission was not confirmed.";
      if (stage.awaitSettlement) turn.settled = false;
    } else if (!handoff) return;
    clearTimeout(gate.deadline);
    turn.lonewolf = void 0;
    if (turn.settled) void this.completeTurn(turn);
  }
  async settleTurn(aborted2 = false) {
    this.inAgentLoop = false;
    const turn = this.pendingTurn;
    if (!turn) {
      await this.publishContextUsage();
      this.startNextTurn();
      return;
    }
    turn.settled = true;
    if (!aborted2 && turn.deferred && !turn.deferred.deadline) {
      const pending = turn.deferred;
      turn.firstUserTimestamp = void 0;
      turn.enhancement = void 0;
      pending.deadline = setTimeout(() => {
        if (this.pendingTurn === turn && turn.deferred === pending) this.dispose("error");
      }, 35e3).unref();
      return;
    }
    clearTimeout(turn.deferred?.deadline);
    turn.deferred = void 0;
    const gate = turn.lonewolf;
    if (!aborted2 && gate?.submitting) {
      gate.deadline ??= setTimeout(() => {
        if (this.pendingTurn === turn && turn.lonewolf === gate) this.dispose("error");
      }, 35e3).unref();
      return;
    }
    if (gate) {
      clearTimeout(gate.deadline);
      turn.lonewolf = void 0;
      turn.outcome = aborted2 ? "cancelled" : "error";
      turn.errorMessage = "Lonewolf enhancement ended without a submission.";
    } else if (aborted2 && turn.outcome !== "error") turn.outcome = "cancelled";
    await this.completeTurn(turn);
  }
  async completeTurn(turn) {
    if (turn.checkingSession) await turn.checkingSession;
    if (this.pendingTurn !== turn || turn.completing || !turn.acknowledged || turn.lonewolf || turn.deferred) return;
    turn.completing = true;
    clearTimeout(turn.cancelDeadline);
    turn.cancelDeadline = void 0;
    this.tools.failOutstanding(this.cancelRequested ? "Cancelled." : "Turn ended before the tool completed.");
    const postStats = await this.publishContextUsage();
    if (this.pendingTurn !== turn) return;
    this.pendingTurn = null;
    if (this.cancelRequested || turn.outcome === "cancelled") turn.resolve("cancelled");
    else if (turn.outcome === "error") {
      const error2 = new Error(turn.errorMessage || "Pi provider failed");
      turn.reject(
        maybeAuthRequiredError(error2, this.clientCapabilities) ?? AgentError.internalError({ reason: "pi_error" }, error2.message)
      );
    } else {
      const preStats = await Promise.race([
        turn.preStats,
        new Promise((resolve8) => {
          const timer = setTimeout(resolve8, SESSION_STATS_TIMEOUT_MS, null);
          timer.unref?.();
        })
      ]);
      let usage = deriveTurnUsage(preStats, postStats);
      if (turn.enhancement) {
        const totalTokens = (postStats?.tokens?.total ?? NaN) - (preStats?.tokens?.total ?? NaN);
        const outputTokens = (postStats?.tokens?.output ?? NaN) - (preStats?.tokens?.output ?? NaN);
        if (Number.isSafeInteger(totalTokens) && Number.isSafeInteger(outputTokens) && totalTokens >= outputTokens && outputTokens >= 0) {
          usage = { totalTokens, inputTokens: totalTokens - outputTokens, outputTokens };
        }
      }
      if (usage && turn.queued.acp) turn.queued.acp.usage = usage;
      turn.resolve(turn.outcome ?? "end_turn");
    }
    this.startNextTurn();
  }
  startNextTurn() {
    if (this.disposed) return;
    if (this.isExecutionBusy()) return;
    const next = this.turnQueue.shift();
    if (next) {
      this.startTurn(next);
    } else {
      this.emitQueueState(false);
    }
  }
  startTurn(t) {
    this.cancelRequested = false;
    this.inAgentLoop = false;
    this.activeMessageId = void 0;
    this.activeMessageKey = void 0;
    if (this.interactions.signal.aborted) this.interactions = new AbortController();
    this.ensureKeepalive();
    const turn = {
      queued: t,
      acknowledged: false,
      settled: false,
      title: t.title,
      resolve: t.resolve,
      reject: t.reject,
      preStats: Promise.resolve(null)
    };
    this.pendingTurn = turn;
    turn.preStats = typeof this.proc.getSessionStats === "function" ? this.proc.getSessionStats(SESSION_STATS_TIMEOUT_MS).catch(() => null) : Promise.resolve(null);
    void this.maybeAutoTitle(t.title);
    this.emitQueueState(true);
    const acceptDisposition = (disposition) => {
      if (this.pendingTurn !== turn || turn.acknowledged) return;
      turn.acknowledged = true;
      if (disposition === "started" || disposition === "queued") turn.settled = false;
      if (disposition === "handled" || turn.settled) void this.completeTurn(turn);
    };
    this.proc.prompt(t.message, t.images, void 0, acceptDisposition).then(acceptDisposition).catch(async (err) => {
      if (this.pendingTurn !== turn) return;
      this.tools.failOutstanding(this.cancelRequested ? "Cancelled." : "Pi prompt failed.");
      await this.flushEmits();
      if (this.pendingTurn !== turn) return;
      const authErr = maybeAuthRequiredError(err, this.clientCapabilities);
      this.pendingTurn = null;
      if (this.cancelRequested) turn.resolve("cancelled");
      else if (authErr) turn.reject(authErr);
      else turn.resolve(this.cancelRequested ? "cancelled" : "error");
      for (const queued of this.turnQueue.splice(0)) queued.resolve("error");
      this.emitQueueState(false);
      void err;
    });
  }
  ensureKeepalive() {
    if (this.keepaliveTimer || this.disposed) return;
    const interval = keepaliveIntervalMs();
    if (interval <= 0) return;
    this.keepaliveTimer = setInterval(
      () => {
        if (!this.isTurnActive()) {
          this.stopKeepalive();
          return;
        }
        if (Date.now() - this.lastUpdateSentAt >= interval) {
          this.emitQueueState(true, true);
        }
      },
      Math.max(250, Math.round(interval / 3))
    );
    this.keepaliveTimer.unref?.();
  }
  stopKeepalive() {
    if (!this.keepaliveTimer) return;
    clearInterval(this.keepaliveTimer);
    this.keepaliveTimer = null;
  }
  /** Whether the current interaction should resolve as cancelled, from any of the abort sources. */
  cancelledLike(signal) {
    return signal?.aborted || this.cancelRequested || this.disposalReason === "cancelled" || this.compactionCancelled;
  }
  emitQueueState(running, keepalive = false) {
    this.emit({
      type: "session_info_update",
      _meta: {
        piAcp: { queueDepth: this.turnQueue.length, running, ...keepalive ? { keepalive: true } : {} }
      }
    });
  }
  emitNotice(title, severity = "info") {
    this.emit(piNoticeUpdate(title, severity, this.clientCapabilities.session?.notices != null));
  }
  /** Render a pi custom (extension) message as labeled transcript output. */
  emitCustomMessage(message) {
    const updates = customMessageUpdates(message);
    for (const update of updates) this.emit(update);
    if (updates.length > 0) {
      const id = message?.id;
      if (typeof id === "string" && id) this.seenCustomEntries.add(id);
    }
    if (typeof message === "object" && message !== null && !Array.isArray(message)) {
      const record5 = message;
      if (record5.customType === "pi-tachikoma:agent-result") {
        const details = typeof record5.details === "object" && record5.details !== null ? record5.details : void 0;
        const agentId = typeof details?.agentId === "string" ? details.agentId : void 0;
        const contentText = normalizePiMessageText(record5.content);
        if (agentId && contentText) this.subagents.onAgentResultMessage(agentId, contentText);
      }
    }
  }
  handlePiEvent(ev) {
    const type = String(ev.type ?? "");
    const current = this.pendingTurn;
    if (current?.checkingSession && type !== "pi_acp_process_error") {
      void current.checkingSession.then(() => {
        if (current === this.pendingTurn) this.handlePiEvent(ev);
      });
      return;
    }
    const toolCallId = typeof ev.toolCallId === "string" ? ev.toolCallId : void 0;
    if (type.startsWith("tool_execution_") && toolCallId && this.tools.isTerminal(toolCallId)) return;
    switch (type) {
      case "message_start": {
        const key = messageKey(ev.message);
        const messageId = this.messageIds.next(ev.message);
        const acp = this.pendingTurn?.queued.acp;
        if (key?.startsWith("user:") && acp && !acp.userMessageId) {
          acp.userMessageId = messageId;
          this.emit({ type: "user_message", messageId, content: acp.prompt });
        } else if (key?.startsWith("assistant:")) {
          this.activeMessageKey = key;
          this.activeMessageId = messageId;
        }
        break;
      }
      case "message_end": {
        const message = typeof ev.message === "object" && ev.message !== null ? ev.message : void 0;
        if (message?.role === "assistant") {
          const messageId = this.activeMessageId ?? this.messageIds.next(message);
          const text3 = normalizePiAssistantText(message.content);
          const thought = normalizePiThoughtText(message.content);
          if (text3) this.emit({ type: "agent_message", messageId, content: [{ type: "text", text: text3 }] });
          if (thought) this.emit({ type: "agent_thought", messageId: `${messageId}:thought`, content: [{ type: "text", text: thought }] });
        }
        const turn = this.pendingTurn;
        if (message?.role === "user" && turn && typeof message.timestamp === "number") {
          turn.firstUserTimestamp ??= message.timestamp;
        }
        if (message?.role === "assistant" && turn && !turn.lonewolf && (!turn.enhancement || turn.enhancement === "active")) {
          turn.outcome = message.stopReason === "error" ? "error" : message.stopReason === "aborted" ? "cancelled" : message.stopReason === "length" ? "max_tokens" : "end_turn";
          turn.errorMessage = message.stopReason === "error" && typeof message.errorMessage === "string" ? message.errorMessage : void 0;
        }
        if (messageKey(ev.message)?.startsWith("assistant:")) {
          this.activeMessageId = void 0;
          this.activeMessageKey = void 0;
        }
        this.emitCustomMessage(ev.message);
        break;
      }
      case "entry_appended": {
        const rawEntry = ev.entry;
        const entry = typeof rawEntry === "object" && rawEntry !== null ? rawEntry : void 0;
        this.handleLonewolfCheckpoint(entry);
        const id = typeof entry?.id === "string" ? entry.id : void 0;
        if (entry?.type === "custom_message" && id && !this.seenCustomEntries.has(id)) {
          this.seenCustomEntries.add(id);
          this.emitCustomMessage({ ...entry, role: "custom" });
        }
        break;
      }
      case "pi_acp_process_error": {
        this.emitNotice(typeof ev.message === "string" ? ev.message : "Pi process stopped.", "error");
        this.tools.failOutstanding("Pi process stopped.");
        this.dispose("error");
        break;
      }
      case "session_info_changed": {
        const name = ev.name;
        if (typeof name === "string" || name === void 0) this.publishTitle(name ?? null);
        break;
      }
      case "message_update": {
        const ame = ev.assistantMessageEvent;
        const key = messageKey(ev.message);
        if (!this.activeMessageId || key && key !== this.activeMessageKey) {
          this.activeMessageId = this.messageIds.next(ev.message);
          this.activeMessageKey = key;
        }
        if (ame?.type === "text_delta" && typeof ame.delta === "string") {
          this.emit({
            type: "agent_message_chunk",
            messageId: this.activeMessageId,
            content: { type: "text", text: ame.delta }
          });
          break;
        }
        if (ame?.type === "thinking_delta" && typeof ame.delta === "string") {
          this.emit({
            type: "agent_thought_chunk",
            messageId: `${this.activeMessageId}:thought`,
            content: { type: "text", text: ame.delta }
          });
          break;
        }
        if (ame && (ame.type === "toolcall_start" || ame.type === "toolcall_delta" || ame.type === "toolcall_end")) {
          this.tools.onStreamed(ame);
          break;
        }
        break;
      }
      case "tool_execution_start": {
        if (ev.toolCallId && (ev.toolName === "Agent" || ev.toolName === "SendMessage")) {
          this.pendingToolArgs.set(String(ev.toolCallId), { toolName: String(ev.toolName), args: ev.args });
        }
        this.tools.onStart(ev);
        break;
      }
      case "tool_execution_update": {
        const callId = ev.toolCallId ? String(ev.toolCallId) : null;
        if (ev.toolName === "Agent" && callId) {
          const pending = this.pendingToolArgs.get(callId);
          const promptArg = pending?.toolName === "Agent" && typeof pending.args?.prompt === "string" ? pending.args.prompt : void 0;
          this.subagents.onToolResult(callId, ev.partialResult, false, promptArg);
        }
        this.tools.onUpdate(ev);
        break;
      }
      case "tool_execution_end": {
        const callId = ev.toolCallId ? String(ev.toolCallId) : null;
        const pending = callId ? this.pendingToolArgs.get(callId) : void 0;
        if (callId) this.pendingToolArgs.delete(callId);
        const childCallId = ev.toolName === "Agent" && callId ? callId : null;
        const promptArg = pending?.toolName === "Agent" && typeof pending.args?.prompt === "string" ? pending.args.prompt : void 0;
        const background = subagentDetailsFromResult(ev.result)?.status === "async_launched";
        if (childCallId && !background) this.subagents.onToolResult(childCallId, ev.result, false, promptArg);
        else if (childCallId && background) this.subagents.declareToolResult(childCallId, ev.result, promptArg);
        this.tools.onEnd(ev);
        if (childCallId && background) {
          this.subagents.onToolResult(childCallId, ev.result, false, promptArg);
          this.backgroundWork();
        } else if (ev.toolName === "Workflow" && callId && !ev.isError) {
          this.subagents.onWorkflowResult(callId, ev.result);
        } else if (ev.toolName === "SendMessage" && callId && !ev.isError) {
          this.subagents.onSendMessage(callId, pending?.args, ev.result);
          this.backgroundWork();
        }
        break;
      }
      case "extension_ui_request": {
        const rawSid = typeof ev.sessionId === "string" ? ev.sessionId : void 0;
        const targetSessionId = rawSid && this.subagents.getSubagentInfo(rawSid) ? rawSid : this.sessionId;
        void handleExtensionUiRequest(ev, {
          sessionId: targetSessionId,
          conn: this.conn,
          clientCapabilities: this.clientCapabilities,
          signal: this.interactions.signal,
          sendResponse: (response) => this.proc.sendExtensionUiResponse(response),
          emit: (update) => this.emit(update, targetSessionId)
        }).catch(() => {
        });
        break;
      }
      case "auto_retry_start": {
        this.emitNotice(formatAutoRetryMessage(ev));
        break;
      }
      case "auto_retry_end": {
        this.emitNotice("Retry finished, resuming.");
        break;
      }
      case "compaction_start":
      case "auto_compaction_start": {
        if (this.activeCompactionId) break;
        this.compactionCancelled = false;
        this.activeCompactionId = randomUUID6();
        if (this.clientCapabilities.session?.compaction != null) {
          this.emit({
            type: "compaction_update",
            compactionId: this.activeCompactionId,
            status: "in_progress"
          });
          break;
        }
        this.emitNotice(
          ev.reason === "manual" ? "Compacting context..." : "Context nearing limit, running automatic compaction..."
        );
        break;
      }
      case "compaction_end":
      case "auto_compaction_end": {
        this.compactionVersion++;
        this.compactionCancelled = ev.aborted === true;
        if (this.clientCapabilities.session?.compaction != null) {
          const result = typeof ev.result === "object" && ev.result !== null ? ev.result : void 0;
          const error2 = typeof ev.errorMessage === "string" && ev.errorMessage ? ev.errorMessage : void 0;
          const summary = typeof result?.summary === "string" ? result.summary : void 0;
          this.emit({
            type: "compaction_update",
            compactionId: this.activeCompactionId ?? randomUUID6(),
            status: ev.aborted === true ? "cancelled" : error2 ? "failed" : "completed",
            ...summary !== void 0 ? { summary: [{ type: "text", text: summary }] } : {},
            ...error2 && ev.aborted !== true ? { error: error2 } : {}
          });
          this.activeCompactionId = void 0;
          break;
        }
        this.activeCompactionId = void 0;
        if (ev.aborted === true) this.emitNotice("Compaction cancelled.");
        else if (typeof ev.errorMessage === "string" && ev.errorMessage)
          this.emitNotice(`Compaction failed: ${ev.errorMessage}`, "error");
        else this.emitNotice("Automatic compaction finished; context was summarized to continue the session.");
        break;
      }
      case "agent_start": {
        this.inAgentLoop = true;
        if (current?.deferred) clearTimeout(current.deferred.deadline);
        if (current?.lonewolf || current?.deferred) current.settled = false;
        break;
      }
      case "turn_end": {
        break;
      }
      case "agent_end": {
        this.inAgentLoop = false;
        break;
      }
      case "agent_settled": {
        void this.settleTurn(ev.aborted === true);
        break;
      }
      default:
        break;
    }
  }
};
function formatAutoRetryMessage(ev) {
  const attempt = Number(ev.attempt);
  const maxAttempts = Number(ev.maxAttempts);
  const delayMs = Number(ev.delayMs);
  if (!Number.isFinite(attempt) || !Number.isFinite(maxAttempts) || !Number.isFinite(delayMs)) {
    return "Retrying...";
  }
  let delaySeconds = Math.round(delayMs / 1e3);
  if (delayMs > 0 && delaySeconds === 0) delaySeconds = 1;
  return `Retrying (attempt ${attempt}/${maxAttempts}, waiting ${delaySeconds}s)...`;
}

// src/acp/core/session-manager.ts
async function spawnSessionProcess(params, setup) {
  const mcpInjection = setup?.mcpServers?.length ? await prepareSessionMcp(setup.mcpServers, setup.bindMcp) : null;
  try {
    const proc = await PiRpcProcess.spawn({ ...params, ...mcpInjection ? { mcpInjection } : {} });
    return { proc, mcpInjection };
  } catch (error2) {
    mcpInjection?.cleanup();
    if (error2 instanceof PiRpcSpawnError) throw AgentError.internalError({ code: error2.code }, error2.message);
    throw error2;
  }
}
var SessionManager = class {
  sessions = /* @__PURE__ */ new Map();
  store = new SessionStore();
  /** Active non-disposed sessions. */
  values() {
    const out = [];
    for (const id of [...this.sessions.keys()]) {
      const session = this.maybeGet(id);
      if (session) out.push(session);
    }
    return out;
  }
  /** Dispose all sessions and their underlying pi subprocesses. */
  disposeAll() {
    for (const [id] of this.sessions) this.close(id);
  }
  /** Get a registered session if it exists (no throw). */
  maybeGet(sessionId) {
    const session = this.sessions.get(sessionId);
    if (session?.isDisposed()) {
      this.close(sessionId);
      return void 0;
    }
    return session;
  }
  /**
   * Dispose a session's underlying pi process and remove it from the manager.
   * Used when clients explicitly reload a session and we want a fresh pi subprocess.
   */
  close(sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    try {
      s.dispose();
    } catch {
    }
    this.sessions.delete(sessionId);
  }
  async create(params) {
    const runtime = await spawnSessionProcess({ cwd: params.cwd, piCommand: params.piCommand }, params);
    const state = await runtime.proc.getState().catch(() => null);
    const sessionId = piStateSessionId(state) ?? crypto.randomUUID();
    return this.getOrCreate(sessionId, { ...params, ...runtime, sessionFile: piStateSessionFile(state) }, true);
  }
  get(sessionId) {
    const s = this.maybeGet(sessionId);
    if (!s) throw AgentError.invalidParams(`Unknown sessionId: ${sessionId}`);
    return s;
  }
  getOrCreate(sessionId, params, isNew = false) {
    const existing = this.maybeGet(sessionId);
    if (existing?.proc === params.proc) return existing;
    try {
      if (existing) throw AgentError.internalError("Pi returned an already active sessionId");
      params.conn.signal.throwIfAborted();
      if (!params.mcpInjection?.degraded) params.mcpInjection?.signal?.throwIfAborted();
      if (isNew && params.sessionFile) this.store.upsert({ sessionId, cwd: params.cwd, sessionFile: params.sessionFile });
      const session = new PiAcpSession({ ...params, sessionId, autoTitle: isNew });
      this.sessions.set(sessionId, session);
      if (params.mcpInjection?.degraded) session.emitMcpInjectionDegraded();
      return session;
    } catch (error2) {
      params.mcpInjection?.cleanup();
      params.proc.dispose();
      throw error2;
    }
  }
};

// src/acp/core/pi-sessions.ts
import { randomUUID as randomUUID7 } from "node:crypto";
import { appendFileSync, readdirSync as readdirSync3, readFileSync as readFileSync6, statSync as statSync4, lstatSync as lstatSync2, realpathSync, openSync as openSync4, readSync as readSync2, closeSync as closeSync4, existsSync as existsSync4 } from "node:fs";
import { dirname as dirname4, join as join6, relative as relative2, resolve as resolve4, isAbsolute as isAbsolute3, sep as sep3 } from "node:path";

// src/acp/core/translate/prompt.ts
function promptToSessionTitle(blocks) {
  const normalized = blocks.filter((block) => block.type === "text").map((block) => block.text).join(" ").replace(/\s+/gu, " ").trim();
  if (!normalized) return null;
  return Array.from(normalized).slice(0, 80).join("");
}
function promptToPiMessage(blocks) {
  let message = "";
  const images = [];
  for (const b of blocks) {
    switch (b.type) {
      case "text":
        message += b.text;
        break;
      case "resource_link":
        message += `
[Context] ${b.uri}`;
        break;
      case "image": {
        images.push({
          type: "image",
          mimeType: b.mimeType,
          data: b.data
        });
        break;
      }
      case "resource": {
        const r = b.resource;
        const uri = typeof r?.uri === "string" ? r.uri : "(unknown)";
        if (typeof r?.text === "string") {
          const mime = typeof r?.mimeType === "string" ? r.mimeType : "text/plain";
          message += `
[Embedded Context] ${uri} (${mime})
${r.text}`;
        } else if (typeof r?.blob === "string") {
          const mime = typeof r?.mimeType === "string" ? r.mimeType : "application/octet-stream";
          const bytes = Buffer.byteLength(r.blob, "base64");
          message += `
[Embedded Context] ${uri} (${mime}, ${bytes} bytes)`;
        } else {
          message += `
[Embedded Context] ${uri}`;
        }
        break;
      }
      case "audio": {
        const bytes = Buffer.byteLength(b.data, "base64");
        message += `
[Audio] (${b.mimeType}, ${bytes} bytes) not supported by pi-acp`;
        break;
      }
      default:
        break;
    }
  }
  return { message, images };
}

// src/acp/core/pi-sessions.ts
var DEFAULT_TAIL_BYTES = 256 * 1024;
var DEFAULT_HEAD_BYTES = 64 * 1024;
var NESTED_SESSION_DIRS = /* @__PURE__ */ new Set(["subagents", "workflows", "worktree-sessions"]);
var sessionFiles = /* @__PURE__ */ new Map();
var cachedSessionsDir;
function isValidSessionId(sessionId) {
  return typeof sessionId === "string" && /^[\w-]+$/.test(sessionId);
}
function isNestedPiSessionFile(file) {
  const root = resolve4(getPiSessionsDir());
  const nested = (base, path) => relative2(base, dirname4(path)).split(sep3).some((segment) => NESTED_SESSION_DIRS.has(segment));
  if (nested(root, resolve4(file))) return true;
  try {
    return nested(realpathSync(root), realpathSync(file));
  } catch {
    return false;
  }
}
function sessionFileCache() {
  const root = resolve4(getPiSessionsDir());
  if (root !== cachedSessionsDir) {
    sessionFiles.clear();
    cachedSessionsDir = root;
  }
  return sessionFiles;
}
function hasLinkedSessionPath(file) {
  const root = resolve4(getPiSessionsDir());
  const pathFromRoot = relative2(root, resolve4(file));
  const segments = pathFromRoot.split(sep3);
  if (segments[0] === ".." || isAbsolute3(pathFromRoot)) return false;
  let path = root;
  for (const segment of segments) {
    path = join6(path, segment);
    if (lstatSync2(path, { throwIfNoEntry: false })?.isSymbolicLink()) return true;
  }
  return false;
}
function readSessionDirFromSettings(agentDir) {
  const settingsPath = join6(agentDir, "settings.json");
  try {
    if (!existsSync4(settingsPath)) return null;
    const raw = readFileSync6(settingsPath, "utf8");
    const data = JSON.parse(raw);
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const sessionDir = data.sessionDir;
    if (typeof sessionDir !== "string" || !sessionDir.trim()) return null;
    return isAbsolute3(sessionDir) ? sessionDir : resolve4(agentDir, sessionDir);
  } catch {
    return null;
  }
}
function getPiSessionsDir() {
  const agentDir = getPiAgentDir();
  return readSessionDirFromSettings(agentDir) ?? join6(agentDir, "sessions");
}
function walkJsonlFiles(dir, out, includeNested = false) {
  let entries;
  try {
    entries = readdirSync3(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = join6(dir, entry.name);
    if (entry.isDirectory() && (includeNested || !NESTED_SESSION_DIRS.has(entry.name))) walkJsonlFiles(path, out, includeNested);
    else if (entry.isFile() && entry.name.endsWith(".jsonl")) out.push(path);
  }
}
function parseJsonLine(line) {
  try {
    const value = JSON.parse(line);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}
function scanLines(path, opts, onLine) {
  let fd;
  try {
    fd = openSync4(path, "r");
  } catch {
    return;
  }
  try {
    const buf = Buffer.alloc(opts.chunkBytes ?? 256 * 1024);
    let leftover = "";
    let offset = 0;
    let count = 0;
    let stop = false;
    const visit = (raw) => {
      const line = raw.trim();
      if (!line) return false;
      count++;
      if (onLine(parseJsonLine(line), line)) return true;
      return opts.maxLines !== void 0 && count >= opts.maxLines;
    };
    while (!stop) {
      if (opts.maxBytes !== void 0 && offset >= opts.maxBytes) break;
      const readLength = opts.maxBytes !== void 0 ? Math.min(buf.length, opts.maxBytes - offset) : buf.length;
      const n = readSync2(fd, buf, 0, readLength, offset);
      if (n <= 0) break;
      offset += n;
      const chunk = leftover + buf.subarray(0, n).toString("utf8");
      const lines = chunk.split(/\r?\n/);
      leftover = lines.pop() ?? "";
      for (const raw of lines) {
        if (visit(raw)) {
          stop = true;
          break;
        }
      }
    }
    if (!stop && leftover.trim()) visit(leftover);
  } catch {
  } finally {
    try {
      closeSync4(fd);
    } catch {
    }
  }
}
function readFirstLine(path) {
  let first = null;
  scanLines(path, { maxLines: 1, maxBytes: DEFAULT_HEAD_BYTES }, (_obj, raw) => {
    first = raw;
    return true;
  });
  return first;
}
function readTail(path, tailBytes = DEFAULT_TAIL_BYTES) {
  const st = statSync4(path);
  const start = Math.max(0, st.size - tailBytes);
  const len = st.size - start;
  const fd = openSync4(path, "r");
  try {
    const buf = Buffer.alloc(len);
    const n = readSync2(fd, buf, 0, buf.length, start);
    return buf.subarray(0, n).toString("utf8");
  } finally {
    try {
      closeSync4(fd);
    } catch {
    }
  }
}
function appendPiSessionTitle(path, title) {
  let parentId = null;
  scanLines(path, {}, (obj) => {
    if (obj?.type !== "session" && typeof obj?.id === "string") parentId = obj.id;
  });
  const separator = readTail(path, 1).endsWith("\n") ? "" : "\n";
  appendFileSync(path, `${separator}${JSON.stringify({ type: "session_info", id: randomUUID7(), parentId, timestamp: (/* @__PURE__ */ new Date()).toISOString(), name: title })}
`, "utf8");
}
function readPiSessionHeader(path) {
  const firstLine = readFirstLine(path);
  const obj = firstLine ? parseJsonLine(firstLine) : null;
  if (!obj || obj.type !== "session") return null;
  const sessionId = typeof obj.id === "string" ? obj.id : null;
  const cwd = typeof obj.cwd === "string" ? obj.cwd : null;
  if (!sessionId || !isValidSessionId(sessionId) || !cwd) return null;
  return { sessionId, cwd, ...typeof obj.parentSession === "string" ? { parentSession: obj.parentSession } : {} };
}
function sessionInfoName(obj) {
  if (!obj || obj.type !== "session_info" || typeof obj.name !== "string") return null;
  return obj.name.trim();
}
function pickTitleFromTail(tail) {
  const lines = tail.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const name = sessionInfoName(parseJsonLine(lines[i]));
    if (name !== null) return name;
  }
  return null;
}
function scanSessionInfoNameFromFile(path) {
  let lastName = null;
  scanLines(path, {}, (obj) => {
    const name = sessionInfoName(obj);
    if (name !== null) lastName = name;
  });
  return lastName;
}
function pickUpdatedAtFromTail(tail) {
  const lines = tail.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const obj = parseJsonLine(lines[i]);
    if (!obj || obj.type !== "message" || typeof obj.timestamp !== "string") continue;
    const d = new Date(obj.timestamp);
    if (Number.isFinite(d.getTime())) return d.toISOString();
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    const obj = parseJsonLine(lines[i]);
    if (!obj || typeof obj.timestamp !== "string") continue;
    const d = new Date(obj.timestamp);
    if (Number.isFinite(d.getTime())) return d.toISOString();
  }
  return null;
}
function pickFallbackTitleFromHead(path) {
  let title = null;
  scanLines(path, { maxLines: 2e3 }, (obj) => {
    if (!obj || obj.type !== "message") return;
    const message = obj.message;
    if (!message || message.role !== "user") return;
    const content = message.content;
    if (typeof content === "string") {
      title = promptToSessionTitle([{ type: "text", text: content }]);
    } else if (Array.isArray(content)) {
      title = promptToSessionTitle(
        content.filter(
          (block) => typeof block === "object" && block !== null && "type" in block && block.type === "text" && "text" in block && typeof block.text === "string"
        )
      );
    }
    return Boolean(title);
  });
  return title;
}
function readPiSessionConfigSelection(path) {
  const selection = {};
  scanLines(path, {}, (entry) => {
    if (!entry) return;
    if (entry.type === "model_change" && typeof entry.provider === "string" && typeof entry.modelId === "string") {
      selection.model = `${entry.provider}/${entry.modelId}`;
    } else if (entry.type === "thinking_level_change" && typeof entry.thinkingLevel === "string") {
      selection.thinkingLevel = entry.thinkingLevel;
    }
  });
  return selection;
}
function readPiSessionTitle(path, tail) {
  try {
    const name = pickTitleFromTail(tail ?? readTail(path)) ?? scanSessionInfoNameFromFile(path);
    return name || pickFallbackTitleFromHead(path);
  } catch {
    return null;
  }
}
function readPiSession(file) {
  const header = readPiSessionHeader(file);
  if (!header) return null;
  let updatedAt = null;
  let title = null;
  try {
    const tail = readTail(file);
    title = readPiSessionTitle(file, tail);
    updatedAt = pickUpdatedAtFromTail(tail);
  } catch {
  }
  if (!updatedAt) {
    try {
      updatedAt = statSync4(file).mtime.toISOString();
    } catch {
    }
  }
  return { sessionId: header.sessionId, cwd: header.cwd, title, updatedAt, sessionFile: file };
}
function listPiSessions() {
  const files = [];
  walkJsonlFiles(resolve4(getPiSessionsDir()), files);
  const items = files.map(readPiSession).filter((item) => item !== null);
  items.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  const cache = sessionFileCache();
  cache.clear();
  for (const item of items) {
    if (!cache.has(item.sessionId)) cache.set(item.sessionId, item.sessionFile);
  }
  return items;
}
function findPiSession(sessionId) {
  if (!isValidSessionId(sessionId)) return null;
  const cache = sessionFileCache();
  const file = cache.get(sessionId);
  if (file && existsSync4(file)) {
    try {
      const item = !hasLinkedSessionPath(file) && !isNestedPiSessionFile(file) ? readPiSession(file) : null;
      if (item?.sessionId === sessionId) return item;
    } catch {
    }
  }
  cache.delete(sessionId);
  return listPiSessions().find((item) => item.sessionId === sessionId) ?? null;
}
function findNestedPiSessionFile(sessionId) {
  if (!isValidSessionId(sessionId)) return null;
  const files = [];
  walkJsonlFiles(resolve4(getPiSessionsDir()), files, true);
  return files.find((file) => isNestedPiSessionFile(file) && readPiSessionHeader(file)?.sessionId === sessionId) ?? null;
}

// src/acp/core/session-deletion.ts
import { lstatSync as lstatSync3, readdirSync as readdirSync4, rmSync, unlinkSync as unlinkSync3 } from "node:fs";
import { dirname as dirname5, isAbsolute as isAbsolute4, join as join7, resolve as resolve5 } from "node:path";
function artifactDirectory(path) {
  const stat = lstatSync3(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`Refusing non-directory or linked session artifacts: ${path}`);
  return true;
}
function deletePiSessionFiles(sessionFile, sessionId) {
  if (!isValidSessionId(sessionId) || isNestedPiSessionFile(sessionFile)) throw new Error("Invalid parent session");
  const file = resolve5(sessionFile);
  if (hasLinkedSessionPath(file)) throw new Error(`Refusing linked session path: ${file}`);
  const stat = lstatSync3(file, { throwIfNoEntry: false });
  const header = stat ? readPiSessionHeader(file) : null;
  if (stat && (!stat.isFile() || stat.isSymbolicLink() || !header)) throw new Error(`Invalid session file: ${file}`);
  const parentId = header?.sessionId ?? sessionId;
  const directory = dirname5(file);
  for (const name of ["subagents", "workflows"]) {
    const root = join7(directory, name);
    if (artifactDirectory(root)) rmSync(join7(root, parentId), { recursive: true, force: true });
  }
  const worktrees = join7(directory, "worktree-sessions");
  if (artifactDirectory(worktrees)) {
    for (const entry of readdirSync4(worktrees, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      const clone2 = join7(worktrees, entry.name);
      const parent = readPiSessionHeader(clone2)?.parentSession;
      if (!parent || !isAbsolute4(parent)) continue;
      const parentPath = resolve5(parent);
      const matches = process.platform === "win32" ? parentPath.toLowerCase() === file.toLowerCase() : parentPath === file;
      if (matches) unlinkSync3(clone2);
    }
  }
  try {
    unlinkSync3(file);
  } catch (error2) {
    if (error2.code !== "ENOENT") throw error2;
  }
}

// src/acp/core/pi-settings.ts
import { existsSync as existsSync5, readFileSync as readFileSync7 } from "node:fs";
import { join as join8, resolve as resolve6 } from "node:path";
function isObject2(x) {
  return Boolean(x) && typeof x === "object" && !Array.isArray(x);
}
function deepMerge(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) {
    const av = out[k];
    if (isObject2(av) && isObject2(v)) out[k] = deepMerge(av, v);
    else out[k] = v;
  }
  return out;
}
function readJsonFile(path) {
  try {
    if (!existsSync5(path)) return {};
    const raw = readFileSync7(path, "utf-8");
    const data = JSON.parse(raw);
    return isObject2(data) ? data : {};
  } catch {
    return {};
  }
}
function getMergedSettings(cwd) {
  const globalSettingsPath = join8(getPiAgentDir(), "settings.json");
  const projectSettingsPath = resolve6(cwd, ".pi", "settings.json");
  const global2 = readJsonFile(globalSettingsPath);
  const project = readJsonFile(projectSettingsPath);
  return deepMerge(global2, project);
}
function getDefaultModelSettings(cwd) {
  const settings = getMergedSettings(cwd);
  const model = isObject2(settings.defaultModel) ? settings.defaultModel : void 0;
  return {
    ...typeof settings.defaultProvider === "string" ? { provider: settings.defaultProvider } : {},
    ...typeof settings.defaultModel === "string" ? { model: settings.defaultModel } : {},
    ...typeof settings.defaultThinkingLevel === "string" ? { thinkingLevel: settings.defaultThinkingLevel } : {},
    ...model && typeof model.provider === "string" ? { provider: model.provider } : {},
    ...model && typeof model.id === "string" ? { model: model.id } : {}
  };
}
function getEnableSkillCommands(cwd) {
  const merged = getMergedSettings(cwd);
  const direct = merged.enableSkillCommands;
  if (typeof direct === "boolean") return direct;
  const nested = isObject2(merged.skills) ? merged.skills.enableSkillCommands : void 0;
  if (typeof nested === "boolean") return nested;
  return true;
}
function getQuietStartup(cwd) {
  const merged = getMergedSettings(cwd);
  const direct = merged.quietStartup;
  if (typeof direct === "boolean") return direct;
  const legacy = merged.quietStart;
  if (typeof legacy === "boolean") return legacy;
  return false;
}

// src/acp/core/pi-commands.ts
function describeFallback(c) {
  const source = typeof c.source === "string" ? c.source : "";
  const location = typeof c.location === "string" ? c.location : "";
  const parts = [];
  if (source) parts.push(source);
  if (location) parts.push(location);
  return parts.length ? `(${parts.join(":")})` : "(command)";
}
function toAvailableCommandsFromPiGetCommands(data, opts) {
  const enableSkillCommands = opts?.enableSkillCommands ?? true;
  const includeExtensionCommands = opts?.includeExtensionCommands ?? true;
  const root = data;
  const commandsRaw = Array.isArray(root?.commands) ? root.commands : Array.isArray(root?.data?.commands) ? root.data.commands : [];
  const out = [];
  for (const c of commandsRaw) {
    const name = typeof c?.name === "string" ? c.name.trim() : "";
    if (!name) continue;
    const source = typeof c?.source === "string" ? c.source : "";
    if (!includeExtensionCommands && source === "extension") continue;
    if (!enableSkillCommands && name.startsWith("skill:")) continue;
    const desc = typeof c?.description === "string" ? c.description.trim() : "";
    out.push({
      name,
      description: desc || describeFallback(c)
    });
  }
  return { commands: out, raw: commandsRaw };
}

// src/acp/core/respawn-guard.ts
function respawnEnvInt(name, fallback) {
  const raw = process.env[name];
  if (raw === void 0 || raw.trim() === "") return fallback;
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}
var RespawnGuard = class {
  attempts = /* @__PURE__ */ new Map();
  // Env overrides are read per attempt (not at construction) so operators
  // and tests can tune them after module load.
  get windowMs() {
    return respawnEnvInt("PI_ACP_RESPAWN_WINDOW_MS", 10 * 60 * 1e3);
  }
  get maxAttempts() {
    return respawnEnvInt("PI_ACP_RESPAWN_MAX_ATTEMPTS", 3);
  }
  /**
   * Records a restore attempt, refusing spawns beyond the per-session budget.
   * Synchronous by design: the common path must not add microtasks before the
   * spawn call. No sleep-based backoff: fast consecutive restores are legitimate
   * (client reloads, test flows), and the budget cap already bounds a crash loop.
   */
  tryAcquire(sessionId) {
    const now = Date.now();
    const windowStart = now - this.windowMs;
    const attempts = (this.attempts.get(sessionId) ?? []).filter((ts) => ts >= windowStart);
    if (attempts.length >= this.maxAttempts) {
      const message = `pi respawn budget exhausted for session ${sessionId}: ${attempts.length} restore attempts within ${Math.round(this.windowMs / 1e3)}s; refusing another respawn until the window clears`;
      process.stderr.write(`[pi-acp] ${message}
`);
      throw AgentError.internalError({ reason: "respawn_budget_exhausted" }, message);
    }
    attempts.push(now);
    this.attempts.set(sessionId, attempts);
  }
};

// src/acp/core/startup-info.ts
var import_cross_spawn3 = __toESM(require_cross_spawn(), 1);
import { existsSync as existsSync6, readFileSync as readFileSync8, readdirSync as readdirSync5, statSync as statSync5 } from "node:fs";
import { join as join9, basename as basename2 } from "node:path";
function runCapture(cmd, args, timeoutMs) {
  return new Promise((resolve8) => {
    let child;
    try {
      const launcher = resolveWindowsLauncher(cmd);
      child = (0, import_cross_spawn3.default)(launcher?.command ?? cmd, [...launcher?.args ?? [], ...args], {
        timeout: timeoutMs,
        windowsHide: true,
        env: getPiChildEnv()
      });
    } catch {
      resolve8(null);
      return;
    }
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", () => resolve8(null));
    child.on("close", () => resolve8({ stdout, stderr }));
  });
}
var installedPiVersion = null;
var latestPiVersion = null;
function getInstalledPiVersion() {
  installedPiVersion ??= runCapture(getPiCommand(process.env.PI_ACP_PI_COMMAND), ["--version"], 800).then((result) => {
    if (!result) return null;
    const installed = (String(result.stdout).trim() || String(result.stderr).trim()).replace(/^v/i, "");
    return installed || null;
  });
  return installedPiVersion;
}
function getLatestPiVersion() {
  latestPiVersion ??= runCapture("npm", ["view", "@earendil-works/pi-coding-agent", "version"], 800).then((result) => {
    if (!result) return null;
    const latest = String(result.stdout).trim().replace(/^v/i, "");
    return latest || null;
  });
  return latestPiVersion;
}
function isSemver(v) {
  return /^\d+\.\d+\.\d+(?:[-+].+)?$/.test(v);
}
function compareSemver(a, b) {
  const pa = a.split(/[.-]/).slice(0, 3).map((n) => Number(n));
  const pb = b.split(/[.-]/).slice(0, 3).map((n) => Number(n));
  for (let i = 0; i < 3; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}
function buildMcpStartupSection(plan) {
  if (!plan || !plan.serverNames.length && !plan.warnings.length) return "";
  const lines = ["## MCP", ""];
  if (plan.serverNames.length && !plan.degraded) {
    lines.push(`- Injected ${plan.serverNames.length} client server(s): ${plan.serverNames.join(", ")}`);
  } else if (plan.serverNames.length && plan.degraded) {
    lines.push(`- Skipped ${plan.serverNames.length} client server(s): ${plan.serverNames.join(", ")}`);
  }
  for (const warning of plan.warnings) lines.push(`- ${warning}`);
  lines.push("");
  return lines.join("\n");
}
async function buildUpdateNotice() {
  const installed = await getInstalledPiVersion();
  if (!installed || !isSemver(installed)) return null;
  const latest = await getLatestPiVersion();
  if (!latest || !isSemver(latest)) return null;
  if (compareSemver(latest, installed) <= 0) return null;
  return `New version available: v${latest} (installed v${installed}). Run: \`npm i -g @earendil-works/pi-coding-agent\``;
}
async function buildStartupInfo(opts) {
  void opts.fileCommands;
  const md = [];
  const installed = await getInstalledPiVersion();
  if (installed) {
    md.push(`pi v${installed}`);
    md.push("---");
    md.push("");
  }
  const addSection = (title, items) => {
    const cleaned = items.map((s) => s.trim()).filter(Boolean);
    if (!cleaned.length) return;
    md.push(`## ${title}`);
    for (const item of cleaned) md.push(`- ${item}`);
    md.push("");
  };
  const contextItems = [];
  const contextPath = join9(opts.cwd, "AGENTS.md");
  if (existsSync6(contextPath)) contextItems.push(contextPath);
  addSection("Context", contextItems);
  const skillsItems = [];
  const pushSkillFromRoot = (root) => {
    try {
      for (const e of readdirSync5(root)) {
        const p = join9(root, e);
        try {
          const st = statSync5(p);
          if (st.isFile() && e.toLowerCase().endsWith(".md")) {
            skillsItems.push(p);
          }
        } catch {
        }
      }
      const stack = [root];
      while (stack.length) {
        const dir = stack.pop();
        let entries = [];
        try {
          entries = readdirSync5(dir);
        } catch {
          continue;
        }
        for (const name of entries) {
          if (name === "node_modules" || name === ".git") continue;
          const p = join9(dir, name);
          let st;
          try {
            st = statSync5(p);
          } catch {
            continue;
          }
          if (st.isDirectory()) {
            stack.push(p);
          } else if (st.isFile() && name === "SKILL.md") {
            skillsItems.push(p);
          }
        }
      }
    } catch {
    }
  };
  const globalSkillsDir = join9(getPiAgentDir(), "skills");
  pushSkillFromRoot(globalSkillsDir);
  const legacyAgentsSkillsDir = join9(process.env.HOME ?? "", ".agents", "skills");
  pushSkillFromRoot(legacyAgentsSkillsDir);
  const projectSkillsDir = join9(opts.cwd, ".pi", "skills");
  pushSkillFromRoot(projectSkillsDir);
  addSection("Skills", skillsItems);
  const promptsItems = [];
  const promptsDir = join9(getPiAgentDir(), "prompts");
  try {
    const prompts = readdirSync5(promptsDir).filter((f) => f.endsWith(".md"));
    for (const f of prompts) promptsItems.push(`/${basename2(f, ".md")}`);
  } catch {
  }
  addSection("Prompts", promptsItems);
  const extItems = [];
  const extDir = join9(getPiAgentDir(), "extensions");
  try {
    const exts = readdirSync5(extDir).filter((f) => f.endsWith(".ts") || f.endsWith(".js"));
    for (const f of exts) extItems.push(join9(extDir, f));
  } catch {
  }
  const settingsPaths = [join9(getPiAgentDir(), "settings.json"), join9(opts.cwd, ".pi", "settings.json")];
  for (const settingsPath of settingsPaths) {
    try {
      const settings = JSON.parse(readFileSync8(settingsPath, "utf-8"));
      const pkgs = Array.isArray(settings?.packages) ? settings.packages : [];
      for (const pkg of pkgs) {
        const s = String(pkg);
        if (s.startsWith("npm:")) {
          extItems.push(`${s}
  - index.ts`);
        } else {
          extItems.push(s);
        }
      }
    } catch {
    }
  }
  addSection("Extensions", extItems);
  if (opts.updateNotice) {
    md.push("---");
    md.push(opts.updateNotice);
    md.push("");
  }
  return md.join("\n").trim() + "\n";
}

// src/acp/core/session-config.ts
var MODEL_CONFIG_ID = "model";
var THOUGHT_LEVEL_CONFIG_ID = "thought_level";
async function getThinkingState(proc, pre) {
  const state = pre?.state ?? await proc.getState();
  const available = await proc.getAvailableThinkingLevels();
  const current = state && typeof state === "object" && "thinkingLevel" in state ? state.thinkingLevel : void 0;
  if (typeof current !== "string" || current.length === 0 || !available.includes(current)) {
    throw new Error("pi returned a thinking level absent from available levels");
  }
  return {
    currentModeId: current,
    availableModes: available.map((id) => ({
      id,
      name: `Thinking: ${id}`,
      description: null
    }))
  };
}
async function getSessionConfiguration(proc, pre) {
  const state = pre?.state ?? await proc.getState();
  const [models, modes] = await Promise.all([getModelState(proc, { ...pre, state }), getThinkingState(proc, { state })]);
  return {
    configOptions: buildConfigOptions({ models, modes }),
    models,
    modes
  };
}
function buildConfigOptions(state) {
  const configOptions = [
    {
      type: "select",
      configId: THOUGHT_LEVEL_CONFIG_ID,
      category: "thought_level",
      name: "Thinking",
      description: "Set the reasoning effort for this session",
      currentValue: state.modes.currentModeId,
      options: state.modes.availableModes.map((mode) => ({
        value: mode.id,
        name: mode.name,
        description: mode.description ?? null
      }))
    }
  ];
  if (state.models?.availableModels.length) {
    configOptions.unshift({
      type: "select",
      configId: MODEL_CONFIG_ID,
      category: "model",
      name: "Model",
      description: "Select the model for this session",
      currentValue: state.models.currentModelId,
      options: state.models.availableModels.map((model) => ({
        value: model.modelId,
        name: model.name,
        description: model.description ?? null
      }))
    });
  }
  return configOptions;
}
async function getModelState(proc, pre) {
  let availableModels = [];
  const data = pre?.availableModels ?? await (async () => {
    try {
      return await proc.getAvailableModels();
    } catch {
      return null;
    }
  })();
  const models = piModelsList(data);
  availableModels = models.map((m) => {
    const provider = String(m?.provider ?? "").trim();
    const id = String(m?.id ?? "").trim();
    if (!provider || !id) return null;
    const rawName = String(m?.name ?? "").trim();
    const modelId = `${provider}/${id}`;
    const name = rawName && rawName !== id ? `${provider}/${rawName}` : `${provider} ${id}`;
    return {
      modelId,
      name,
      description: null
    };
  }).filter(Boolean);
  let currentModelId = null;
  const state = pre?.state ?? await (async () => {
    try {
      return await proc.getState();
    } catch {
      return null;
    }
  })();
  const model = state?.model;
  if (model && typeof model === "object") {
    const provider = String(model.provider ?? "").trim();
    const id = String(model.id ?? "").trim();
    if (provider && id) currentModelId = `${provider}/${id}`;
  }
  if (!availableModels.length && !currentModelId) return null;
  if (!currentModelId) currentModelId = availableModels[0]?.modelId ?? "default";
  return {
    availableModels,
    currentModelId: currentModelId ?? availableModels[0]?.modelId ?? "default"
  };
}
async function applyInitialConfigOptions(proc, requested) {
  if (!requested) return;
  for (const item of requested) {
    if (item.type !== "id" || typeof item.value !== "string") continue;
    let option = (await getSessionConfiguration(proc)).configOptions.find((candidate) => candidate.configId === item.configId && candidate.type === "select");
    if (!option?.options.some((value) => value.value === item.value)) continue;
    if (item.configId === MODEL_CONFIG_ID) await setSessionModel(proc, item.value);
    else if (item.configId === THOUGHT_LEVEL_CONFIG_ID) await proc.setThinkingLevel(item.value);
  }
}
async function emitConfigOptionsUpdate(conn, sessionId, proc) {
  const { configOptions, modes } = await getSessionConfiguration(proc);
  await conn.sessionUpdate({
    sessionId,
    update: { type: "current_mode_update", currentModeId: modes.currentModeId }
  });
  await conn.sessionUpdate({
    sessionId,
    update: {
      type: "config_option_update",
      configOptions
    }
  });
  return configOptions;
}
async function setSessionModel(proc, requestedModelId) {
  let provider = null;
  let modelId = null;
  if (requestedModelId.includes("/")) {
    const [candidateProvider, ...rest] = requestedModelId.split("/");
    provider = candidateProvider;
    modelId = rest.join("/");
  } else {
    modelId = requestedModelId;
  }
  if (!provider) {
    const data = await proc.getAvailableModels();
    const models = piModelsList(data);
    const found = models.find((m) => String(m?.id) === modelId);
    if (found) {
      provider = String(found.provider);
      modelId = String(found.id);
    }
  }
  if (!provider || !modelId) {
    throw AgentError.invalidParams(`Unknown modelId: ${requestedModelId}`);
  }
  await proc.setModel(provider, modelId);
}

// src/acp/core/catalog.ts
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFileSync as readFileSync9, statSync as statSync6 } from "node:fs";
import { join as join10, resolve as resolve7 } from "node:path";
var execFileAsync = promisify(execFile);
var MAX_CACHED_CATALOGS = 64;
var catalogs = /* @__PURE__ */ new Map();
var exactThinking = /* @__PURE__ */ new Map();
var levelOrder = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
function readJson(path) {
  try {
    return JSON.parse(readFileSync9(path, "utf8"));
  } catch {
    return null;
  }
}
function thinkingLevelMap(model) {
  const agentDir = getPiAgentDir();
  const roots = [readJson(join10(agentDir, "models-store.json")), readJson(join10(agentDir, "models.json"))];
  for (const root of roots) {
    const provider = root?.providers?.[model.provider] ?? root?.[model.provider];
    const candidates = [
      ...Array.isArray(provider?.models) ? provider.models.filter((item) => item?.id === model.id) : [],
      provider?.modelOverrides?.[model.id],
      root?.models?.[model.provider]?.[model.id]
    ];
    for (const candidate of candidates) {
      if (candidate?.thinkingLevelMap && typeof candidate.thinkingLevelMap === "object") return candidate.thinkingLevelMap;
    }
  }
  return void 0;
}
function applyStaticThinking(model) {
  if (model.thinking !== "yes") return { ...model, levels: ["off"] };
  const map = thinkingLevelMap(model);
  const levels = map ? levelOrder.filter((level) => level === "off" || (level === "xhigh" || level === "max" ? map[level] !== void 0 : map[level] !== null)) : ["off", "minimal", "low", "medium", "high"];
  return { ...model, levels };
}
function parseModels(output2) {
  return output2.split(/\r?\n/).flatMap((line) => {
    const columns = line.trim().split(/\s{2,}/);
    if (columns[0] === "provider" || columns.length < 5) return [];
    const [provider, id, , , thinking] = columns;
    if (!provider || !id || !["yes", "no"].includes(thinking ?? "")) return [];
    return [{ provider, id, name: `${provider} ${id}`, thinking: thinking === "yes" ? "yes" : "no" }];
  });
}
async function listModels(cwd) {
  const cmd = getPiCommand(process.env.PI_ACP_PI_COMMAND);
  const launcher = resolveWindowsLauncher(cmd, cwd);
  const file = launcher?.command ?? cmd;
  const args = [...launcher?.args ?? [], "--list-models"];
  const { stdout } = await execFileAsync(file, args, {
    cwd,
    env: getPiChildEnv(),
    windowsHide: true,
    timeout: 3e4,
    ...process.platform === "win32" && !launcher && /\.(cmd|bat)$/i.test(cmd) ? { shell: true } : {}
  });
  return parseModels(stdout).map(applyStaticThinking);
}
function configStamp(agentDir, cwd) {
  const paths = [
    join10(agentDir, "models.json"),
    join10(agentDir, "models-store.json"),
    join10(agentDir, "settings.json"),
    resolve7(cwd, ".pi", "settings.json")
  ];
  return paths.map((path) => {
    const stat = statSync6(path, { throwIfNoEntry: false });
    return stat ? `${stat.mtimeMs}:${stat.size}` : "0";
  }).join("|");
}
function withThinkingLevels(options, levels) {
  const thinking = options.find((option) => option.configId === "thought_level");
  if (!thinking) return options;
  const selected = thinking.currentValue;
  return options.map((option) => option.configId !== "thought_level" ? option : {
    ...option,
    currentValue: levels.includes(selected) ? selected : levels[0] ?? "off",
    options: levels.map((value) => ({ value, name: `Thinking: ${value}` }))
  });
}
async function getModelCatalog(cwd, modelId) {
  const agentDir = getPiAgentDir();
  const key = `${agentDir}\0${process.env.PI_ACP_PI_COMMAND ?? ""}\0${cwd}`;
  const stamp = configStamp(agentDir, cwd);
  let entry = catalogs.get(key);
  if (!entry || entry.stamp !== stamp) {
    const pending = listModels(cwd).then((models2) => {
      const defaultOptions2 = [];
      if (models2.length) defaultOptions2.push({
        type: "select",
        configId: "model",
        category: "model",
        name: "Model",
        currentValue: `${models2[0].provider}/${models2[0].id}`,
        options: models2.map((model) => ({ value: `${model.provider}/${model.id}`, name: `${model.provider} ${model.id}` }))
      });
      defaultOptions2.push({
        type: "select",
        configId: "thought_level",
        category: "thought_level",
        name: "Thinking",
        currentValue: models2[0]?.levels?.includes("medium") ? "medium" : "off",
        options: (models2[0]?.levels ?? ["off"]).map((value) => ({ value, name: `Thinking: ${value}` }))
      });
      return { models: models2, defaultOptions: defaultOptions2 };
    }).catch((error2) => {
      if (catalogs.get(key)?.pending === pending) catalogs.delete(key);
      throw error2;
    });
    if (!catalogs.has(key) && catalogs.size >= MAX_CACHED_CATALOGS) catalogs.delete(catalogs.keys().next().value);
    entry = { stamp, pending };
    catalogs.set(key, entry);
  }
  const { models, defaultOptions } = await entry.pending;
  if (!modelId) return defaultOptions;
  const exact = exactThinking.get(key)?.get(modelId);
  if (exact) return withThinkingLevels(defaultOptions, exact);
  const matched = models.find((model) => `${model.provider}/${model.id}` === modelId);
  if (!matched?.levels) return defaultOptions;
  return withThinkingLevels(defaultOptions, matched.levels);
}
function recordExactThinking(cwd, modelId, levels) {
  const key = `${getPiAgentDir()}\0${process.env.PI_ACP_PI_COMMAND ?? ""}\0${cwd}`;
  let models = exactThinking.get(key);
  if (!models) {
    if (exactThinking.size >= MAX_CACHED_CATALOGS) exactThinking.delete(exactThinking.keys().next().value);
    models = /* @__PURE__ */ new Map();
    exactThinking.set(key, models);
  }
  models.set(modelId, [...levels]);
}

// src/acp/core/builtin-commands.ts
import { existsSync as existsSync7, readFileSync as readFileSync10, realpathSync as realpathSync2 } from "node:fs";
import { join as join11, dirname as dirname6 } from "node:path";
import { spawnSync } from "node:child_process";
function builtinAvailableCommands() {
  return [
    {
      name: "compact",
      description: "Manually compact the session context",
      input: { hint: "optional custom instructions" }
    },
    {
      name: "autocompact",
      description: "Toggle automatic context compaction",
      input: { hint: "on|off|toggle" }
    },
    {
      name: "export",
      description: "Export session to an HTML file in the session cwd"
    },
    {
      name: "session",
      description: "Show session stats (messages, tokens, cost, session file)"
    },
    {
      name: "name",
      description: "Set session display name",
      input: { hint: "<name>" }
    },
    {
      name: "steering",
      description: "Get/set pi steering message delivery mode (how queued steering messages are delivered)",
      input: { hint: "(no args to show) all | one-at-a-time" }
    },
    {
      name: "follow-up",
      description: "Get/set pi follow-up message delivery mode (how queued follow-up messages are delivered)",
      input: { hint: "(no args to show) all | one-at-a-time" }
    },
    {
      name: "changelog",
      description: "Show pi changelog"
    }
  ];
}
function mergeCommands(a, b) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  for (const c of [...b, ...a]) {
    if (seen.has(c.name)) continue;
    seen.add(c.name);
    out.push(c);
  }
  return out;
}
async function runCompact(ctx) {
  const customInstructions = ctx.args.join(" ").trim() || void 0;
  const compact = await ctx.session.compact(customInstructions, ctx.signal);
  if (compact.cancelled) return { stopReason: "cancelled" };
  const res = compact.result;
  if (ctx.clientCapabilities.session?.compaction != null) return { stopReason: "end_turn" };
  const r = res && typeof res === "object" ? res : null;
  const tokensBefore = typeof r?.tokensBefore === "number" ? r.tokensBefore : null;
  const summary = typeof r?.summary === "string" ? r.summary : null;
  const headerLines = [
    `Compaction completed.${customInstructions ? " (custom instructions applied)" : ""}`,
    tokensBefore !== null ? `Tokens before: ${tokensBefore}` : null
  ].filter(Boolean);
  const text3 = headerLines.join("\n") + (summary ? `

${summary}` : "");
  return ctx.reply(text3);
}
async function runSessionStats(ctx) {
  const stats = await ctx.session.proc.getSessionStats();
  const lines = [];
  if (stats?.sessionId) lines.push(`Session: ${stats.sessionId}`);
  if (stats?.sessionFile) lines.push(`Session file: ${stats.sessionFile}`);
  if (typeof stats?.totalMessages === "number") lines.push(`Messages: ${stats.totalMessages}`);
  if (typeof stats?.cost === "number") lines.push(`Cost: ${stats.cost}`);
  const t = stats?.tokens;
  if (t && typeof t === "object") {
    const parts = [];
    if (typeof t.input === "number") parts.push(`in ${t.input}`);
    if (typeof t.output === "number") parts.push(`out ${t.output}`);
    if (typeof t.cacheRead === "number") parts.push(`cache read ${t.cacheRead}`);
    if (typeof t.cacheWrite === "number") parts.push(`cache write ${t.cacheWrite}`);
    if (typeof t.total === "number") parts.push(`total ${t.total}`);
    if (parts.length) lines.push(`Tokens: ${parts.join(", ")}`);
  }
  const text3 = lines.length ? lines.join("\n") : `Session stats:
${JSON.stringify(stats, null, 2)}`;
  return ctx.reply(text3);
}
async function runName(ctx) {
  const name = ctx.args.join(" ").trim();
  if (!name) return ctx.reply("Usage: /name <name>");
  try {
    await ctx.session.setSessionName(name);
  } catch (e) {
    const msg = errorMessage(e);
    const hint = /set_session_name/i.test(msg) ? " This requires a newer pi version that supports `set_session_name` in RPC mode." : "";
    return ctx.reply(`Failed to set session name: ${msg}${hint}`);
  }
  return ctx.reply(`Session name set: ${name}`);
}
function deliveryModeCommand(config2) {
  return async (ctx) => {
    const modeRaw = String(ctx.args[0] ?? "").toLowerCase();
    const current = piStateDeliveryMode(await ctx.session.proc.getState(), config2.stateKey);
    if (!modeRaw) return ctx.reply(`${config2.label} mode: ${current || "unknown"}`);
    if (modeRaw !== "all" && modeRaw !== "one-at-a-time") {
      return ctx.reply(`Usage: /${config2.cmd} all | /${config2.cmd} one-at-a-time`);
    }
    await config2.set(ctx.session, modeRaw);
    return ctx.reply(`${config2.label} mode set to: ${modeRaw}`);
  };
}
async function runChangelog(ctx) {
  const findChangelog = () => {
    try {
      const whichCmd = process.platform === "win32" ? "where" : "which";
      const which = spawnSync(whichCmd, ["pi"], { encoding: "utf-8" });
      const piPath = String(which.stdout ?? "").split(/\r?\n/)[0]?.trim();
      if (piPath) {
        const resolved = realpathSync2(piPath);
        const pkgRoot = dirname6(dirname6(resolved));
        const p = join11(pkgRoot, "CHANGELOG.md");
        if (existsSync7(p)) return p;
      }
    } catch {
    }
    try {
      const npmRoot = spawnSync("npm", ["root", "-g"], { encoding: "utf-8" });
      const root = String(npmRoot.stdout ?? "").trim();
      if (root) {
        const p = join11(root, "@earendil-works", "pi-coding-agent", "CHANGELOG.md");
        if (existsSync7(p)) return p;
      }
    } catch {
    }
    return null;
  };
  const changelogPath = findChangelog();
  if (!changelogPath) {
    return ctx.reply("Changelog not found (couldn't locate pi installation).");
  }
  let text3 = "";
  try {
    text3 = readFileSync10(changelogPath, "utf-8");
  } catch (e) {
    return ctx.reply(`Failed to read changelog: ${errorMessage(e)}`);
  }
  const maxChars = 2e4;
  if (text3.length > maxChars) text3 = text3.slice(0, maxChars) + "\n\n...(truncated)...";
  return ctx.reply(text3);
}
async function runExport(ctx) {
  const session = ctx.session;
  const state = await session.proc.getState();
  const sessionFile = piStateSessionFile(state);
  const messageCount = piStateMessageCount(state);
  if (!sessionFile || messageCount === 0 || !existsSync7(sessionFile)) {
    return ctx.reply("Nothing to export yet (no session messages). Send a prompt first.");
  }
  try {
    const raw = readFileSync10(sessionFile, "utf-8");
    if (raw.trim().length === 0) {
      return ctx.reply("Nothing to export yet (empty session file). Send a prompt first.");
    }
  } catch {
    return ctx.reply("Couldn't read session file for export. Try sending a prompt first.");
  }
  const safeSessionId = session.sessionId.replace(/[^a-zA-Z0-9_-]/g, "_");
  const outputPath = join11(session.cwd, `pi-session-${safeSessionId}.html`);
  let resultPath = "";
  try {
    const result = await session.proc.exportHtml(outputPath);
    resultPath = result.path;
  } catch (e) {
    return ctx.reply(`Export failed: ${errorMessage(e)}`);
  }
  if (!resultPath) {
    return ctx.reply("Export failed: no output path returned by pi.");
  }
  const uri = `file://${resultPath}`;
  await ctx.conn.sessionUpdate({
    sessionId: session.sessionId,
    update: {
      type: "agent_message_chunk",
      content: {
        type: "text",
        text: "Session exported: "
      }
    }
  });
  await ctx.conn.sessionUpdate({
    sessionId: session.sessionId,
    update: {
      type: "agent_message_chunk",
      content: {
        type: "resource_link",
        name: `pi-session-${safeSessionId}.html`,
        uri,
        mimeType: "text/html",
        title: "Session exported"
      }
    }
  });
  return { stopReason: "end_turn" };
}
async function runAutocompact(ctx) {
  const mode = (ctx.args[0] ?? "toggle").toLowerCase();
  let enabled = null;
  if (mode === "on" || mode === "true" || mode === "enable" || mode === "enabled") enabled = true;
  else if (mode === "off" || mode === "false" || mode === "disable" || mode === "disabled") enabled = false;
  if (enabled === null) {
    const current = piStateAutoCompactionEnabled(await ctx.session.proc.getState());
    enabled = !current;
  }
  await ctx.session.proc.setAutoCompaction(enabled);
  return ctx.reply(`Auto-compaction ${enabled ? "enabled" : "disabled"}.`);
}
var handlers = {
  compact: runCompact,
  session: runSessionStats,
  name: runName,
  steering: deliveryModeCommand({
    cmd: "steering",
    label: "Steering",
    stateKey: "steeringMode",
    set: (session, mode) => session.proc.setSteeringMode(mode)
  }),
  "follow-up": deliveryModeCommand({
    cmd: "follow-up",
    label: "Follow-up",
    stateKey: "followUpMode",
    set: (session, mode) => session.proc.setFollowUpMode(mode)
  }),
  changelog: runChangelog,
  export: runExport,
  autocompact: runAutocompact
};
function errorMessage(error2) {
  return error2 instanceof Error ? error2.message : String(error2);
}
async function runBuiltinCommand(cmd, ctx, onMatch) {
  const handler = handlers[cmd];
  if (!handler) return null;
  await onMatch();
  const reply = async (text3) => {
    await ctx.conn.sessionUpdate({
      sessionId: ctx.session.sessionId,
      update: {
        type: "agent_message_chunk",
        content: { type: "text", text: text3 }
      }
    });
    return { stopReason: "end_turn" };
  };
  return handler({ ...ctx, reply });
}

// src/acp/core/agent.ts
function checkMcpBinding(session) {
  const mcp = session.mcpInjection;
  if (mcp?.signal?.aborted && !mcp.degraded) {
    session.dispose();
    throw new AgentError(-32800, "Request cancelled");
  }
}
function checkInitialConfig(params) {
  validateMcpServers(params.mcpServers);
  if (params.configOptions === void 0) return;
  if (!Array.isArray(params.configOptions)) throw AgentError.invalidParams("configOptions must be an array");
  const ids = /* @__PURE__ */ new Set();
  for (const item of params.configOptions) {
    if (!item || typeof item !== "object" || typeof item.configId !== "string" || !item.configId || typeof item.type !== "string" || !("value" in item) || ids.has(item.configId)) {
      throw AgentError.invalidParams("configOptions entries must have unique configId, type, and value fields");
    }
    ids.add(item.configId);
  }
}
function warnAdditionalDirectories(method, dirs) {
  if (Array.isArray(dirs) && dirs.length > 0) {
    process.stderr.write(`[pi-acp] ${method}: additionalDirectories is not supported by pi; ignoring ${dirs.length} path(s)
`);
  }
}
function backgroundSnapshot(session) {
  if (typeof session?.backgroundSnapshot === "function") return session.backgroundSnapshot();
  const background = session?.backgroundWork?.() ?? [];
  return background.length ? { background } : {};
}
async function restoreMessagesWithSubagents(session, messages, emit) {
  session.seedMessageIds(emit ? [] : messages);
  const replayed = /* @__PURE__ */ new Set();
  const children = /* @__PURE__ */ new Set();
  let compacted = false;
  for (const message of messages) {
    const record5 = typeof message === "object" && message !== null ? message : void 0;
    if (record5?.role === "compactionSummary") compacted = true;
    let childUpdates = [];
    if (record5?.role === "toolResult" && typeof record5.toolCallId === "string" && record5.toolCallId) {
      const launch = record5.toolName === "Agent";
      const reference = record5.toolName === "SendMessage" && !record5.isError;
      const agentId = (launch || reference) && subagentDetailsFromResult(record5)?.agentId;
      const runId = record5.toolName === "Workflow" && workflowDetailsFromResult(record5)?.runId;
      if (agentId && !replayed.has(agentId)) {
        replayed.add(agentId);
        childUpdates = session.replaySubagent(launch ? record5.toolCallId : void 0, record5, !!emit);
      } else if (runId && !replayed.has(runId)) {
        replayed.add(runId);
        childUpdates = session.replayWorkflow(record5.toolCallId, record5, !!emit);
      }
    }
    if (!emit) continue;
    for (const update of childUpdates) if (update.type === "subagent") children.add(update.sessionId);
    const first = childUpdates[0];
    const declareFirst = first?.type === "subagent" && record5?.toolName !== "Workflow";
    if (declareFirst) await emit(first);
    for (const update of session.replayMessage(message)) await emit(update);
    for (let i = declareFirst ? 1 : 0; i < childUpdates.length; i++) await emit(childUpdates[i]);
  }
  if (compacted) session.restoreSavedSubagents();
  return children;
}
var PiAcpAgent = class {
  conn;
  /** Also used to register in-memory sessions in core tests. */
  sessions = new SessionManager();
  store = new SessionStore();
  clientCapabilities = {};
  restoringSessions = /* @__PURE__ */ new Map();
  idempotencyKeys = /* @__PURE__ */ new Map();
  respawnGuard = new RespawnGuard();
  dispose() {
    this.idempotencyKeys.clear();
    this.sessions.disposeAll();
  }
  /** Resolves a known child subagent session owned by any active root session. */
  findKnownSubagent(sessionId) {
    if (typeof this.sessions.values !== "function") return null;
    for (const session of this.sessions.values()) {
      const info = session.getSubagentInfo?.(sessionId);
      if (info) return { parent: session, info };
    }
    return null;
  }
  /** Returns the owning root sessionId for a known child subagent, or the original id otherwise. */
  rootSessionIdFor(sessionId) {
    return this.findKnownSubagent(sessionId)?.parent.sessionId ?? sessionId;
  }
  rejectIfKnownSubagent(sessionId, method) {
    if (!this.findKnownSubagent(sessionId)) return;
    throw AgentError.invalidParams(
      { sessionId, reason: "subagent_read_only", method },
      `Subagent session ${sessionId} does not support ${method}`
    );
  }
  // Remember recent session cwd and use it as the default filter.
  lastSessionCwd = null;
  constructor(conn, _config) {
    this.conn = conn;
    void _config;
  }
  cleanupFailedNewSession(sessionId, state) {
    this.sessions.close(sessionId);
    const stateSessionFile = piStateSessionFile(state);
    const sessionFile = stateSessionFile && stateSessionFile.trim() ? stateSessionFile : this.store.get(sessionId)?.sessionFile;
    if (typeof sessionFile === "string" && sessionFile.trim()) {
      try {
        if (existsSync8(sessionFile)) unlinkSync4(sessionFile);
      } catch {
      }
    }
    this.store.delete(sessionId);
  }
  findStoredSession(sessionId) {
    if (!isValidSessionId(sessionId)) throw AgentError.invalidParams("Invalid sessionId");
    const stored = this.store.get(sessionId);
    if (stored?.cwd && stored?.sessionFile) {
      if (isNestedPiSessionFile(stored.sessionFile) || hasLinkedSessionPath(stored.sessionFile)) {
        throw new AgentError(-32002, "Session not found");
      }
      return { cwd: stored.cwd, sessionFile: stored.sessionFile };
    }
    const piSession = findPiSession(sessionId);
    if (!piSession) return null;
    this.store.upsert({
      sessionId,
      cwd: piSession.cwd,
      sessionFile: piSession.sessionFile
    });
    return {
      cwd: piSession.cwd,
      sessionFile: piSession.sessionFile
    };
  }
  async restoreSession(sessionId, opts) {
    if (!isValidSessionId(sessionId)) throw AgentError.invalidParams("Invalid sessionId");
    const existing = this.sessions.maybeGet(sessionId);
    if (existing) return existing;
    const inFlight = this.restoringSessions.get(sessionId);
    if (inFlight) return inFlight;
    const restorePromise = (async () => {
      const stored = this.findStoredSession(sessionId);
      if (!stored) {
        throw AgentError.invalidParams(`Unknown sessionId: ${sessionId}`);
      }
      const cwd = opts?.cwd ?? stored.cwd;
      this.respawnGuard.tryAcquire(sessionId);
      const fileCommands = loadSlashCommands(cwd);
      const runtime = await spawnSessionProcess({
        cwd,
        sessionPath: stored.sessionFile,
        piCommand: process.env.PI_ACP_PI_COMMAND
      }, opts);
      const session = this.sessions.getOrCreate(sessionId, {
        cwd,
        mcpServers: opts?.mcpServers ?? [],
        conn: this.conn,
        ...runtime,
        fileCommands,
        clientCapabilities: this.clientCapabilities,
        sessionFile: stored.sessionFile
      });
      try {
        this.lastSessionCwd = cwd;
        this.store.upsert({ sessionId, cwd, sessionFile: stored.sessionFile });
        if (!opts) session.restoreSavedSubagents();
        const title = readPiSessionTitle(stored.sessionFile);
        if (title) await session.publishTitle(title, null);
        return session;
      } catch (err) {
        if (this.sessions.maybeGet(sessionId) === session) this.sessions.close(sessionId);
        throw err;
      }
    })();
    this.restoringSessions.set(sessionId, restorePromise);
    try {
      return await restorePromise;
    } finally {
      this.restoringSessions.delete(sessionId);
    }
  }
  async initialize(clientCapabilities2 = {}) {
    this.clientCapabilities = clientCapabilities2;
    return {
      name: "tachikoma-acp",
      title: "Tachikoma ACP adapter",
      version: "0.1.0"
    };
  }
  async newSession(params) {
    checkInitialConfig(params);
    if (!isAbsolute5(params.cwd)) {
      throw AgentError.invalidParams(`cwd must be an absolute path: ${params.cwd}`);
    }
    warnAdditionalDirectories("session/new", params.additionalDirectories);
    this.lastSessionCwd = params.cwd;
    const fileCommands = loadSlashCommands(params.cwd);
    const enableSkillCommands = getEnableSkillCommands(params.cwd);
    const session = await this.sessions.create({
      cwd: params.cwd,
      bindMcp: params.bindMcp,
      mcpServers: params.mcpServers ?? [],
      conn: this.conn,
      fileCommands,
      piCommand: process.env.PI_ACP_PI_COMMAND,
      clientCapabilities: this.clientCapabilities
    });
    let state = null;
    let availableModels = null;
    let stateErr = null;
    let availableModelsErr = null;
    await Promise.all([
      session.proc.getState().then((s) => {
        state = s;
      }).catch((err) => {
        stateErr = err;
        state = null;
      }),
      session.proc.getAvailableModels().then((m) => {
        availableModels = m;
      }).catch((err) => {
        availableModelsErr = err;
        availableModels = null;
      })
    ]);
    const availableModelsAuthErr = maybeAuthRequiredError(availableModelsErr, this.clientCapabilities);
    if (availableModelsAuthErr) {
      this.cleanupFailedNewSession(session.sessionId, state);
      throw availableModelsAuthErr;
    }
    if (availableModelsErr) {
      this.cleanupFailedNewSession(session.sessionId, state);
      throw AgentError.internalError({}, String(availableModelsErr?.message ?? availableModelsErr));
    }
    const rawModelsCount = piModelsList(availableModels).length;
    if (rawModelsCount === 0) {
      this.cleanupFailedNewSession(session.sessionId, state);
      throw AgentError.authRequired(
        {
          authMethods: getAuthMethods({
            supportsTerminalAuthMeta: this.clientCapabilities._meta?.["terminal-auth"] === true
          })
        },
        "Configure an API key or log in with an OAuth provider."
      );
    }
    if (stateErr && maybeAuthRequiredError(stateErr, this.clientCapabilities)) {
      this.cleanupFailedNewSession(session.sessionId, state);
      throw AgentError.authRequired(
        {
          authMethods: getAuthMethods({
            supportsTerminalAuthMeta: this.clientCapabilities._meta?.["terminal-auth"] === true
          })
        },
        "Configure an API key or log in with an OAuth provider."
      );
    }
    let configuration;
    try {
      if (stateErr) throw stateErr;
      await applyInitialConfigOptions(session.proc, params.configOptions);
      configuration = params.configOptions?.length ? await getSessionConfiguration(session.proc) : await getSessionConfiguration(session.proc, { state, availableModels });
    } catch (err) {
      this.cleanupFailedNewSession(session.sessionId, state);
      throw maybeAuthRequiredError(err, this.clientCapabilities) ?? AgentError.internalError({}, String(err?.message ?? err));
    }
    const { configOptions, models, modes } = configuration;
    if (models) recordExactThinking(params.cwd, models.currentModelId, modes.availableModes.map((mode) => mode.id));
    const quietStartup = getQuietStartup(params.cwd);
    const updateNotice = await buildUpdateNotice();
    let preludeText = quietStartup ? updateNotice ? updateNotice + "\n" : "" : await buildStartupInfo({
      cwd: params.cwd,
      fileCommands,
      updateNotice
    });
    checkMcpBinding(session);
    const mcpSection = buildMcpStartupSection(session.mcpInjection);
    if (mcpSection) preludeText = preludeText ? `${preludeText}${mcpSection}` : mcpSection;
    if (preludeText) session.setStartupInfo(preludeText);
    const response = {
      sessionId: session.sessionId,
      configOptions,
      models,
      modes,
      _meta: {
        piAcp: {
          startupInfo: preludeText || null
        }
      }
    };
    if (preludeText) setTimeout(() => session.sendStartupInfoIfPending(), 0);
    this.advertiseCommandsAfter(session, { enableSkillCommands, fileCommands });
    return response;
  }
  async prompt(params, signal) {
    this.rejectIfKnownSubagent(params.sessionId, "session/prompt");
    const key = params.idempotencyKey;
    if (key != null && (typeof key !== "string" || key.length < 1 || key.length > 255)) {
      throw AgentError.invalidParams("idempotencyKey must be a string of 1 to 255 characters");
    }
    if (key == null) return this.performPrompt(params, signal);
    const keys = this.idempotencyKeys.get(params.sessionId) ?? /* @__PURE__ */ new Map();
    const previous = keys.get(key);
    if (previous) return previous;
    const request = this.performPrompt(params, signal);
    if (keys.size >= 1e3) keys.delete(keys.keys().next().value);
    keys.set(key, request);
    this.idempotencyKeys.set(params.sessionId, keys);
    try {
      return await request;
    } catch (error2) {
      if (keys.get(key) === request) keys.delete(key);
      throw error2;
    }
  }
  async performPrompt(params, signal) {
    if (signal?.aborted) throw new AgentError(-32800, "Request cancelled", signal.reason);
    let started = false;
    let response;
    try {
      const session = await this.restoreSession(params.sessionId);
      await session.waitForReplay?.();
      if (signal?.aborted) throw new AgentError(-32800, "Request cancelled", signal.reason);
      await this.conn.sessionUpdate({
        sessionId: params.sessionId,
        update: { type: "turn_state", state: "running", ...backgroundSnapshot(session) }
      });
      started = true;
      if (signal?.aborted) throw new AgentError(-32800, "Request cancelled", signal.reason);
      const turn = { prompt: params.prompt };
      const echoLocalPrompt = async () => {
        const messageId = `pi-acp:user:${randomUUID8()}`;
        await this.conn.sessionUpdate({
          sessionId: params.sessionId,
          update: { type: "user_message", messageId, content: turn.prompt }
        });
        return messageId;
      };
      response = await this.runPrompt(session, turn, echoLocalPrompt);
      return { userMessageId: turn.userMessageId ?? await echoLocalPrompt(), ...response };
    } catch (error2) {
      if (signal?.aborted && !(error2 instanceof AgentError && error2.code === -32800)) {
        throw new AgentError(-32800, "Request cancelled", signal.reason);
      }
      throw error2;
    } finally {
      if (started) {
        await this.conn.sessionUpdate({
          sessionId: params.sessionId,
          update: { type: "turn_state", state: "idle", ...response, ...backgroundSnapshot(this.sessions.maybeGet(params.sessionId)) }
        }).catch((err) => {
          if (response) throw err;
        });
      }
    }
  }
  async runPrompt(session, turn, echoLocalPrompt) {
    const { message, images } = promptToPiMessage(turn.prompt);
    if (images.length === 0 && message.trimStart().startsWith("/")) {
      const trimmed = message.trim();
      const space = trimmed.indexOf(" ");
      const cmd = space === -1 ? trimmed.slice(1) : trimmed.slice(1, space);
      const argsString = space === -1 ? "" : trimmed.slice(space + 1);
      const args = parseCommandArgs(argsString);
      const builtin = await runBuiltinCommand(cmd, {
        session,
        conn: this.conn,
        args,
        clientCapabilities: this.clientCapabilities
      }, async () => {
        turn.userMessageId = await echoLocalPrompt();
      });
      if (builtin) return builtin;
    }
    const result = await session.prompt(message, images, promptToSessionTitle(turn.prompt) ?? void 0, void 0, turn);
    if (result === "error" && !session.wasCancelRequested()) {
      throw AgentError.internalError({}, "Pi prompt failed");
    }
    const stopReason = result === "error" ? "cancelled" : result;
    return { stopReason, ...turn.usage ? { usage: turn.usage } : {} };
  }
  async cancel(params) {
    const session = this.sessions.maybeGet(params.sessionId);
    if (session) {
      await session.cancel();
      return;
    }
    const subagent = this.findKnownSubagent(params.sessionId);
    if (subagent?.info.canCancel) {
      await subagent.parent.cancelSubagent(params.sessionId);
    }
  }
  async listSessions(params = {}) {
    const all = listPiSessions();
    const effectiveCwd = params.cwd ?? this.lastSessionCwd;
    const filtered = effectiveCwd ? all.filter((s) => s.cwd === effectiveCwd) : all;
    const offset = params.cursor ? Number.parseInt(params.cursor, 10) : 0;
    const start = Number.isFinite(offset) && offset > 0 ? offset : 0;
    const PAGE_SIZE = 50;
    const page = filtered.slice(start, start + PAGE_SIZE);
    const sessions = page.map((s) => ({
      sessionId: s.sessionId,
      cwd: s.cwd,
      title: s.title,
      updatedAt: s.updatedAt
    }));
    const nextCursor = start + PAGE_SIZE < filtered.length ? String(start + PAGE_SIZE) : null;
    return { sessions, nextCursor, _meta: {} };
  }
  async loadSession(params) {
    checkInitialConfig(params);
    if (!isAbsolute5(params.cwd)) {
      throw AgentError.invalidParams(`cwd must be an absolute path: ${params.cwd}`);
    }
    this.rejectIfKnownSubagent(params.sessionId, "session/load");
    warnAdditionalDirectories("session/load", params.additionalDirectories);
    if (this.restoringSessions.has(params.sessionId)) throw AgentError.invalidParams("Session restoration already in progress");
    this.sessions.close(params.sessionId);
    this.lastSessionCwd = params.cwd;
    const stored = this.findStoredSession(params.sessionId);
    if (!stored) {
      throw AgentError.invalidParams(`Unknown sessionId: ${params.sessionId}`);
    }
    const enableSkillCommands = getEnableSkillCommands(params.cwd);
    const session = await this.restoreSession(params.sessionId, {
      cwd: params.cwd,
      mcpServers: params.mcpServers,
      bindMcp: params.bindMcp
    });
    try {
      const { configOptions, models, modes } = await getSessionConfiguration(session.proc);
      if (models) recordExactThinking(params.cwd, models.currentModelId, modes.availableModes.map((mode) => mode.id));
      const fileCommands = loadSlashCommands(params.cwd);
      this.store.upsert({ sessionId: params.sessionId, cwd: params.cwd, sessionFile: stored.sessionFile });
      const messages = piMessagesList(await session.proc.getMessages());
      await restoreMessagesWithSubagents(session, messages, (update) => this.conn.sessionUpdate({ sessionId: session.sessionId, update }));
      checkMcpBinding(session);
      this.advertiseCommandsAfter(session, { enableSkillCommands, fileCommands });
      return { configOptions, models, modes, _meta: { piAcp: { startupInfo: null } } };
    } catch (err) {
      if (this.sessions.maybeGet(session.sessionId) === session) this.sessions.close(session.sessionId);
      throw err;
    }
  }
  /** Advertise slash commands after a response so the client knows the session
   * exists (clients ignore notifications for unknown session ids), preferring
   * pi's live command list over file-based prompt templates. */
  advertiseCommandsAfter(session, opts) {
    setTimeout(() => {
      void (async () => {
        if (session.isDisposed() || this.conn.signal.aborted) return;
        await session.publishContextUsage();
        try {
          const pi = await session.proc.getCommands();
          const { commands } = toAvailableCommandsFromPiGetCommands(pi, {
            enableSkillCommands: opts.enableSkillCommands,
            includeExtensionCommands: true
          });
          await this.conn.sessionUpdate({
            sessionId: session.sessionId,
            update: {
              type: "available_commands_update",
              availableCommands: mergeCommands(commands, builtinAvailableCommands())
            }
          });
          return;
        } catch {
        }
        await this.conn.sessionUpdate({
          sessionId: session.sessionId,
          update: {
            type: "available_commands_update",
            availableCommands: mergeCommands(toAvailableCommands(opts.fileCommands), builtinAvailableCommands())
          }
        });
      })().catch(() => {
      });
    }, 0);
  }
  async forkSession(params) {
    checkInitialConfig(params);
    if (!isAbsolute5(params.cwd)) {
      throw AgentError.invalidParams(`cwd must be an absolute path: ${params.cwd}`);
    }
    this.rejectIfKnownSubagent(params.sessionId, "session/fork");
    warnAdditionalDirectories("session/fork", params.additionalDirectories);
    const stored = this.findStoredSession(params.sessionId);
    if (!stored) {
      throw AgentError.invalidParams(`Unknown sessionId: ${params.sessionId}`);
    }
    const fileCommands = loadSlashCommands(params.cwd);
    const { proc, mcpInjection } = await spawnSessionProcess({
      cwd: params.cwd,
      forkSessionPath: stored.sessionFile,
      piCommand: process.env.PI_ACP_PI_COMMAND
    }, params);
    const state = await proc.getState().catch(() => null);
    const sessionId = piStateSessionId(state) ?? crypto.randomUUID();
    const sessionFile = piStateSessionFile(state);
    const session = this.sessions.getOrCreate(sessionId, {
      cwd: params.cwd,
      mcpServers: params.mcpServers ?? [],
      conn: this.conn,
      proc,
      fileCommands,
      mcpInjection,
      clientCapabilities: this.clientCapabilities,
      sessionFile
    });
    try {
      this.lastSessionCwd = params.cwd;
      if (sessionFile) this.store.upsert({ sessionId, cwd: params.cwd, sessionFile });
      await applyInitialConfigOptions(proc, params.configOptions);
      const { configOptions, modes, models } = await getSessionConfiguration(proc);
      if (models) recordExactThinking(params.cwd, models.currentModelId, modes.availableModes.map((mode) => mode.id));
      checkMcpBinding(session);
      return { sessionId, modes, configOptions };
    } catch (err) {
      if (this.sessions.maybeGet(sessionId) === session) this.sessions.close(sessionId);
      throw err;
    }
  }
  async resumeSession(params) {
    checkInitialConfig(params);
    if (params.replayFrom != null && (typeof params.replayFrom !== "object" || params.replayFrom.type !== "start")) {
      throw AgentError.invalidParams("Unsupported replay cursor");
    }
    if (!isAbsolute5(params.cwd)) {
      throw AgentError.invalidParams(`cwd must be an absolute path: ${params.cwd}`);
    }
    this.rejectIfKnownSubagent(params.sessionId, "session/resume");
    const existing = this.sessions.maybeGet(params.sessionId);
    const session = await this.restoreSession(params.sessionId, {
      cwd: params.cwd,
      mcpServers: params.mcpServers ?? [],
      bindMcp: params.bindMcp
    });
    if (session.cwd !== params.cwd || !isDeepStrictEqual(session.mcpServers, params.mcpServers ?? [])) {
      throw AgentError.invalidParams("Close the session before resuming with a different cwd or MCP servers");
    }
    try {
      await applyInitialConfigOptions(session.proc, params.configOptions);
      const { configOptions, modes, models } = await getSessionConfiguration(session.proc);
      if (models) recordExactThinking(params.cwd, models.currentModelId, modes.availableModes.map((mode) => mode.id));
      if (params.replayFrom?.type === "start") {
        session.beginReplay();
        try {
          const messages = piMessagesList(await session.proc.getMessages());
          const emit = (update) => this.conn.sessionUpdate({ sessionId: session.sessionId, update });
          const children = await restoreMessagesWithSubagents(session, messages, emit);
          for (const targetSessionId of children) await emit({ type: "replay_complete", targetSessionId });
          await emit({ type: "replay_complete" });
        } finally {
          await session.endReplay();
        }
      } else if (!existing) {
        await restoreMessagesWithSubagents(session, piMessagesList(await session.proc.getMessages()));
      }
      for (const update of session.backgroundDeclarations()) {
        await this.conn.sessionUpdate({ sessionId: session.sessionId, update });
      }
      await this.conn.sessionUpdate({
        sessionId: session.sessionId,
        update: { type: "turn_state", state: session.isTurnActive() ? "running" : "idle", ...backgroundSnapshot(session) }
      });
      checkMcpBinding(session);
      this.lastSessionCwd = session.cwd;
      return { configOptions, modes };
    } catch (err) {
      if (!existing && this.sessions.maybeGet(session.sessionId) === session) this.sessions.close(session.sessionId);
      throw err;
    }
  }
  async sessionOptions(params, signal) {
    if (!isAbsolute5(params.cwd)) throw AgentError.invalidParams(`cwd must be an absolute path: ${params.cwd}`);
    if (signal?.aborted) throw new AgentError(-32800, "Request cancelled", signal.reason);
    if (params.sessionId != null && !isValidSessionId(params.sessionId)) throw AgentError.invalidParams("Invalid sessionId");
    let selection;
    if (params.sessionId) {
      const active = this.sessions.maybeGet(params.sessionId);
      if (active) {
        if (active.cwd !== params.cwd) throw AgentError.invalidParams("cwd does not match session");
        return { configOptions: (await getSessionConfiguration(active.proc)).configOptions };
      }
      const subagent = this.findKnownSubagent(params.sessionId);
      if (subagent) {
        const effectiveCwd = subagent.info.cwd || subagent.parent.cwd;
        if (effectiveCwd !== params.cwd) throw AgentError.invalidParams("cwd does not match session");
        const fromFile = subagent.info.sessionFile && existsSync8(subagent.info.sessionFile) ? readPiSessionConfigSelection(subagent.info.sessionFile) : {};
        selection = {
          model: subagent.info.model ?? fromFile.model,
          thinkingLevel: subagent.info.thinkingLevel ?? fromFile.thinkingLevel
        };
      } else {
        const stored = this.findStoredSession(params.sessionId);
        if (!stored || !existsSync8(stored.sessionFile)) throw new AgentError(-32002, "Session not found", { sessionId: params.sessionId });
        if (stored.cwd !== params.cwd) throw AgentError.invalidParams("cwd does not match session");
        selection = readPiSessionConfigSelection(stored.sessionFile);
      }
    } else {
      selection = getDefaultModelSettings(params.cwd);
    }
    const selectedModel = selection.provider && selection.model ? `${selection.provider}/${selection.model}` : selection.model;
    const options = await getModelCatalog(params.cwd, selectedModel);
    const configOptions = options.map((option) => {
      if (option.configId === MODEL_CONFIG_ID) {
        if (selectedModel && !option.options.some((item) => item.value === selectedModel)) {
          return { ...option, currentValue: selectedModel, options: [...option.options, { value: selectedModel, name: selectedModel }] };
        }
        return { ...option, ...selectedModel ? { currentValue: selectedModel } : {} };
      }
      if (option.configId === THOUGHT_LEVEL_CONFIG_ID) {
        return { ...option, currentValue: selection.thinkingLevel && option.options.some((item) => item.value === selection.thinkingLevel) ? selection.thinkingLevel : option.currentValue };
      }
      return option;
    });
    if (signal?.aborted) throw new AgentError(-32800, "Request cancelled", signal.reason);
    return { configOptions };
  }
  async sessionStatus(params) {
    if (!isValidSessionId(params.sessionId)) throw AgentError.invalidParams("Invalid sessionId");
    const active = this.sessions.maybeGet(params.sessionId);
    if (active) return { status: "open", state: { state: active.isTurnActive() ? "running" : "idle", ...backgroundSnapshot(active) } };
    const subagent = this.findKnownSubagent(params.sessionId);
    if (subagent) return { status: subagent.info.live ? "open" : "saved", state: subagent.info.state };
    const stored = this.findStoredSession(params.sessionId);
    if (!stored || !existsSync8(stored.sessionFile)) throw new AgentError(-32002, "Session not found", { sessionId: params.sessionId });
    return { status: "saved" };
  }
  async setSessionTitle(params) {
    if (!isValidSessionId(params.sessionId)) throw AgentError.invalidParams("Invalid sessionId");
    this.rejectIfKnownSubagent(params.sessionId, "session/set_title");
    const title = typeof params.title === "string" ? params.title.replace(/[\r\n]+/g, " ").trim() : "";
    if (!title) throw AgentError.invalidParams("title must not be empty");
    const active = this.sessions.maybeGet(params.sessionId);
    if (active) {
      await active.setSessionName(title);
    } else {
      const stored = this.findStoredSession(params.sessionId);
      if (!stored || !existsSync8(stored.sessionFile)) throw new AgentError(-32002, "Session not found", { sessionId: params.sessionId });
      appendPiSessionTitle(stored.sessionFile, title);
    }
    return { title };
  }
  async closeSession(params) {
    this.rejectIfKnownSubagent(params.sessionId, "session/close");
    await this.restoringSessions.get(params.sessionId)?.catch(() => {
    });
    this.sessions.close(params.sessionId);
    this.idempotencyKeys.delete(params.sessionId);
    return {};
  }
  async deleteSession(params) {
    if (!isValidSessionId(params.sessionId)) throw AgentError.invalidParams("Invalid sessionId");
    this.rejectIfKnownSubagent(params.sessionId, "session/delete");
    await this.restoringSessions.get(params.sessionId)?.catch(() => {
    });
    const stored = this.store.get(params.sessionId);
    const sessionFile = stored?.sessionFile ?? findPiSession(params.sessionId)?.sessionFile;
    if (sessionFile ? isNestedPiSessionFile(sessionFile) : findNestedPiSessionFile(params.sessionId)) {
      throw new AgentError(-32002, "Session not found");
    }
    await this.closeSession(params);
    if (!stored && !sessionFile) return {};
    if (sessionFile) {
      try {
        deletePiSessionFiles(sessionFile, params.sessionId);
      } catch (err) {
        throw AgentError.internalError({}, `Failed to delete session: ${String(err)}`);
      }
    }
    this.store.delete(params.sessionId);
    return {};
  }
  async setSessionMode(params) {
    this.rejectIfKnownSubagent(params.sessionId, "session/set_mode");
    const session = await this.restoreSession(params.sessionId);
    const mode = params.modeId;
    if (typeof mode !== "string" || mode.length === 0) {
      throw AgentError.invalidParams("Expected nonempty string modeId");
    }
    await session.proc.setThinkingLevel(mode);
    await emitConfigOptionsUpdate(this.conn, session.sessionId, session.proc);
    return {};
  }
  async setSessionConfigOption(params) {
    this.rejectIfKnownSubagent(params.sessionId, "session/set_config_option");
    const session = await this.restoreSession(params.sessionId);
    const configId = String(params.configId);
    let modelChanged = false;
    if (typeof params.value !== "string") {
      throw AgentError.invalidParams(`Expected string value for config option: ${configId}`);
    }
    const available = (await getSessionConfiguration(session.proc)).configOptions.find((option) => option.configId === configId);
    if (!available || !available.options.some((option) => option.value === params.value)) {
      throw AgentError.invalidParams(`Invalid value for config option: ${configId}`);
    }
    if (configId === MODEL_CONFIG_ID) {
      await setSessionModel(session.proc, params.value);
      modelChanged = true;
    } else if (configId === THOUGHT_LEVEL_CONFIG_ID) {
      if (params.value.length === 0) {
        throw AgentError.invalidParams("Expected nonempty thinking level");
      }
      await session.proc.setThinkingLevel(params.value);
    } else {
      throw AgentError.invalidParams(`Unknown config option: ${configId}`);
    }
    const configOptions = await emitConfigOptionsUpdate(this.conn, session.sessionId, session.proc);
    if (modelChanged) await session.publishContextUsage();
    return { configOptions };
  }
};

// src/acp/adapters/acp.ts
import { randomUUID as randomUUID9 } from "node:crypto";

// node_modules/@agentclientprotocol/sdk/dist/mcp/http.js
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

// node_modules/@agentclientprotocol/sdk/dist/mcp/header-annotations.js
var SCHEMA_MAPS = [
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas",
  "dependencies"
];
var SCHEMA_VALUES = [
  "additionalItems",
  "additionalProperties",
  "unevaluatedItems",
  "unevaluatedProperties",
  "contains",
  "contentSchema",
  "not",
  "if",
  "then",
  "else",
  "propertyNames"
];
var SCHEMA_ARRAYS = ["allOf", "anyOf", "oneOf", "prefixItems"];
function stripHeaderAnnotations(result) {
  if (!isJsonObject(result) || !Array.isArray(result.tools))
    return result;
  return {
    ...result,
    tools: result.tools.map((tool) => isJsonObject(tool) && tool.inputSchema !== void 0 ? { ...tool, inputSchema: stripSchemaAnnotation(tool.inputSchema) } : tool)
  };
}
function stripSchemaAnnotation(schema) {
  if (!isJsonObject(schema))
    return schema;
  const out = { ...schema };
  delete out["x-mcp-header"];
  for (const key of SCHEMA_MAPS) {
    const children = out[key];
    if (isJsonObject(children)) {
      out[key] = Object.fromEntries(Object.entries(children).map(([name, child]) => [
        name,
        stripSchemaAnnotation(child)
      ]));
    }
  }
  if (out.items !== void 0) {
    out.items = Array.isArray(out.items) ? out.items.map(stripSchemaAnnotation) : stripSchemaAnnotation(out.items);
  }
  for (const key of SCHEMA_VALUES) {
    if (out[key] !== void 0)
      out[key] = stripSchemaAnnotation(out[key]);
  }
  for (const key of SCHEMA_ARRAYS) {
    const children = out[key];
    if (Array.isArray(children)) {
      out[key] = children.map(stripSchemaAnnotation);
    }
  }
  return out;
}

// node_modules/@agentclientprotocol/sdk/dist/transports/node-body.js
function drainRejectedRequest(req) {
  watchRejectedRequest(req, true);
}
function watchRejectedRequest(req, drain = false) {
  if (req.destroyed || req.readableEnded) {
    return;
  }
  const cleanup = () => {
    req.off("error", onError);
    req.off("end", cleanup);
    req.off("close", cleanup);
    req.off("aborted", cleanup);
  };
  const onError = () => {
    cleanup();
  };
  req.once("error", onError);
  req.once("end", cleanup);
  req.once("close", cleanup);
  req.once("aborted", cleanup);
  if (drain) {
    req.resume();
  }
}
async function readRequestBody(req, maxRequestBodyBytes) {
  const contentLength = requestContentLength(req);
  if (contentLength !== void 0 && contentLength > maxRequestBodyBytes) {
    watchRejectedRequest(req);
    throw new RequestBodyTooLargeError(maxRequestBodyBytes);
  }
  const decoder = new TextDecoder();
  return new Promise((resolve8, reject) => {
    let body = "";
    let receivedBytes = 0;
    let settled = false;
    const cleanup = () => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      req.off("aborted", onAborted);
      req.off("close", onClose);
    };
    const settleRejected = (error2, cleanupNow = true) => {
      if (settled) {
        if (cleanupNow) {
          cleanup();
        }
        return;
      }
      settled = true;
      if (cleanupNow) {
        cleanup();
      }
      reject(error2);
    };
    const onData = (chunk) => {
      if (settled) {
        return;
      }
      receivedBytes += requestBodyChunkByteLength(chunk);
      if (receivedBytes > maxRequestBodyBytes) {
        req.pause();
        settleRejected(new RequestBodyTooLargeError(maxRequestBodyBytes), false);
        return;
      }
      if (typeof chunk === "string") {
        body += chunk.length === 0 ? decoder.decode(new Uint8Array(), { stream: true }) : decoder.decode();
        body += chunk;
        return;
      }
      body += decoder.decode(requestBodyChunkBytes(chunk), { stream: true });
    };
    const onEnd = () => {
      cleanup();
      if (settled) {
        return;
      }
      settled = true;
      resolve8(body + decoder.decode());
    };
    const onError = (error2) => {
      settleRejected(error2);
    };
    const onAborted = () => {
      settleRejected(new Error("Request aborted"));
    };
    const onClose = () => {
      settleRejected(new Error("Request closed"));
    };
    req.once("end", onEnd);
    req.once("error", onError);
    req.once("aborted", onAborted);
    req.once("close", onClose);
    req.on("data", onData);
  });
}
function requestContentLength(req) {
  const header = req.headers["content-length"];
  const value = Array.isArray(header) ? header[0] : header;
  if (value === void 0) {
    return void 0;
  }
  const normalized = value.trim();
  if (!/^\d+$/.test(normalized)) {
    return void 0;
  }
  const contentLength = Number(normalized);
  return Number.isSafeInteger(contentLength) ? contentLength : Number.POSITIVE_INFINITY;
}
function requestBodyChunkByteLength(chunk) {
  if (typeof chunk === "string") {
    return Buffer.byteLength(chunk);
  }
  if (chunk instanceof Uint8Array) {
    return chunk.byteLength;
  }
  return Buffer.byteLength(String(chunk));
}
function requestBodyChunkBytes(chunk) {
  if (chunk instanceof Uint8Array) {
    return chunk;
  }
  return Buffer.from(String(chunk));
}
var RequestBodyTooLargeError = class extends Error {
  constructor(maxRequestBodyBytes) {
    super(`Request body exceeds ${maxRequestBodyBytes} bytes`);
  }
};

// node_modules/@agentclientprotocol/sdk/dist/mcp/http.js
var MCP_META_SUBSCRIPTION_ID = "io.modelcontextprotocol/subscriptionId";
var HMAC_CONTEXT = "mcp-over-acp-http-adapter/server/v1\0";
var SSE_KEEPALIVE_MS = 15e3;
var BridgeErrorCode = {
  /** The bridge or the provider has reached a limit. */
  resourceLimitExceeded: -33e3,
  /** The provider has no registration for the server ID. */
  serverUnavailable: -33001,
  /** The request failed for any other reason. */
  requestFailed: -33002
};
var McpOverAcpHttpBridge = class {
  caller;
  listeners = /* @__PURE__ */ new WeakMap();
  /** The one object this bridge uses to stand for each connection. */
  connections = /* @__PURE__ */ new WeakMap();
  maxActiveRequests;
  maxRequestBodyBytes;
  maxBufferedResponseBytes;
  attribution;
  constructor(caller, options = {}) {
    this.caller = caller;
    this.maxActiveRequests = positiveInteger("maxActiveRequests", options.maxActiveRequests ?? 64);
    this.maxRequestBodyBytes = positiveInteger("maxRequestBodyBytes", options.maxRequestBodyBytes ?? 1024 * 1024);
    this.maxBufferedResponseBytes = positiveInteger("maxBufferedResponseBytes", options.maxBufferedResponseBytes ?? 1024 * 1024);
    this.attribution = options.attribution;
  }
  /**
   * Returns the object that stands for the ACP connection behind `context`
   * in this bridge: the `connection` that
   * {@link McpOverAcpHttpBridgeOptions.attribution} gets for an HTTP request
   * forwarded on it.
   *
   * Every context of one connection gives the same object, including the
   * `client` of each request handler, which is a new object per request. Use
   * it to key what the host knows about a connection, then look that up by
   * `request.connection`. It holds no request state, and SDK helpers that
   * take a context accept it.
   */
  connection(context) {
    return this.connectionFor(connectionOf(context));
  }
  connectionFor(cx) {
    let connection = this.connections.get(cx);
    if (!connection) {
      connection = Object.freeze({ [connectionContextOf]: () => cx });
      this.connections.set(cx, connection);
    }
    return connection;
  }
  /**
   * Returns an HTTP declaration that serves `server` over the connection
   * behind `context`, preserving its name and metadata.
   */
  async toHttp(context, server2) {
    const listener = await this.listener(connectionOf(context));
    const token = mac(listener.secret, server2.serverId).toString("base64url");
    return {
      type: "http",
      name: server2.name,
      url: `http://127.0.0.1:${listener.port}/${serverRoute(server2.serverId)}`,
      headers: [{ name: "Authorization", value: `Bearer ${token}` }],
      ...server2._meta === void 0 ? {} : { _meta: server2._meta }
    };
  }
  /**
   * Replaces every `"type": "acp"` entry of a session's `mcpServers` with an
   * HTTP declaration, leaving other entries unchanged.
   */
  async adaptServers(context, servers) {
    return Promise.all(servers.map((server2) => isMcpServerAcp(server2) ? this.toHttp(context, server2) : server2));
  }
  listener(cx) {
    if (cx.signal.aborted) {
      return Promise.reject(new Error("ACP connection is closed"));
    }
    let listener = this.listeners.get(cx);
    if (!listener) {
      listener = this.startListener(cx);
      this.listeners.set(cx, listener);
      listener.catch(() => this.listeners.delete(cx));
    }
    return listener;
  }
  async startListener(cx) {
    const context = this.connectionFor(cx);
    const state = {
      server: createServer(),
      port: 0,
      secret: randomBytes(32),
      active: 0
    };
    state.server.on("request", (req, res) => {
      void this.handle(state, context, req, res).catch((error2) => {
        console.error("MCP-over-ACP HTTP bridge failed", error2);
        if (!res.headersSent) {
          sendJsonRpcError(res, 500, null, BridgeErrorCode.requestFailed, "MCP bridge failure");
        } else {
          res.destroy();
        }
      });
    });
    await new Promise((resolve8, reject) => {
      state.server.once("error", reject);
      state.server.listen(0, "127.0.0.1", () => {
        state.server.off("error", reject);
        resolve8();
      });
    });
    state.server.on("error", (error2) => {
      console.error("MCP-over-ACP HTTP listener error", error2);
    });
    state.port = state.server.address().port;
    const close = () => {
      this.listeners.delete(cx);
      state.server.close();
      state.server.closeAllConnections();
    };
    if (cx.signal.aborted)
      close();
    else
      cx.signal.addEventListener("abort", close, { once: true });
    return state;
  }
  async handle(listener, context, req, res) {
    const checked = this.checkTransport(listener, req);
    if (!checked.ok) {
      drainRejectedRequest(req);
      sendJsonRpcError(res, checked.status, null, checked.code, checked.message, checked.headers);
      return;
    }
    const { serverId } = checked;
    if (listener.active >= this.maxActiveRequests) {
      drainRejectedRequest(req);
      sendJsonRpcError(res, 429, null, BridgeErrorCode.resourceLimitExceeded, "Too many outstanding MCP responses");
      return;
    }
    listener.active += 1;
    res.once("close", () => {
      listener.active -= 1;
    });
    let body;
    try {
      body = await readRequestBody(req, this.maxRequestBodyBytes);
    } catch (error2) {
      if (error2 instanceof RequestBodyTooLargeError) {
        sendJsonRpcError(res, 413, null, BridgeErrorCode.resourceLimitExceeded, "Request body too large");
        drainRejectedRequest(req);
      } else {
        res.destroy();
      }
      return;
    }
    const request = parseRequest(body, req);
    if ("status" in request) {
      sendJsonRpcError(res, request.status, request.id, request.code, request.message, void 0, request.data);
      return;
    }
    await this.forward(context, serverId, request, res);
  }
  /** Checks everything that must precede reading the body. */
  checkTransport(listener, req) {
    for (const name of [
      "origin",
      "authorization",
      "mcp-protocol-version",
      "mcp-method",
      "mcp-name"
    ]) {
      if (headerCount(req, name) > 1) {
        return {
          ok: false,
          status: 400,
          code: -32020,
          message: "HeaderMismatch: duplicate routing or authentication header"
        };
      }
    }
    if (!validOrigin(req)) {
      return {
        ok: false,
        status: 403,
        code: -32600,
        message: "Invalid Origin"
      };
    }
    const route = new URL(req.url ?? "/", "http://127.0.0.1").pathname.slice(1);
    const serverId = parseServerRoute(route);
    if (serverId === void 0) {
      return {
        ok: false,
        status: 404,
        code: -32601,
        message: "Unknown MCP route"
      };
    }
    if (!authorized(req.headers.authorization, listener.secret, serverId)) {
      return {
        ok: false,
        status: 401,
        code: -32600,
        message: "Unauthorized",
        headers: { "www-authenticate": "Bearer" }
      };
    }
    if (req.method !== "POST") {
      return {
        ok: false,
        status: 405,
        code: -32600,
        message: "Only POST is supported",
        headers: { allow: "POST" }
      };
    }
    if (!acceptsJsonAndSse(req.headers.accept)) {
      return {
        ok: false,
        status: 406,
        code: -32600,
        message: "Accept must include application/json and text/event-stream"
      };
    }
    const mediaType = req.headers["content-type"]?.split(";")[0]?.trim();
    if (mediaType?.toLowerCase() !== "application/json") {
      return {
        ok: false,
        status: 415,
        code: -32600,
        message: "Expected application/json"
      };
    }
    return { ok: true, serverId };
  }
  /**
   * Asks the host which session and tool call `request` belongs to. Without a
   * resolver, or for a request it does not match, the result is empty and the
   * request is forwarded without attribution.
   *
   * Returns `undefined` when `signal` aborted before the resolver settled:
   * the request was abandoned, and must not be forwarded.
   */
  async resolveAttribution(connection, serverId, request, signal) {
    const resolver = this.attribution;
    if (!resolver)
      return {};
    let stopWaiting;
    const abandoned = new Promise((resolve8) => {
      stopWaiting = () => resolve8(void 0);
      signal.addEventListener("abort", stopWaiting, { once: true });
    });
    let attribution;
    try {
      attribution = await Promise.race([
        // `async` so that a resolver that throws synchronously rejects here.
        // The race also handles a rejection that comes after the abort.
        (async () => resolver({
          connection,
          serverId,
          method: request.method,
          params: request.params,
          signal
        }))(),
        abandoned
      ]);
    } catch (error2) {
      if (signal.aborted)
        return void 0;
      throw error2;
    } finally {
      signal.removeEventListener("abort", stopWaiting);
    }
    if (signal.aborted)
      return void 0;
    if (attribution === void 0)
      return {};
    const { sessionId, toolCallId } = attribution;
    if (typeof sessionId !== "string" || toolCallId !== void 0 && typeof toolCallId !== "string") {
      throw new TypeError("The attribution resolver must return undefined or an object with a string sessionId and an optional string toolCallId");
    }
    return toolCallId === void 0 ? { sessionId } : { sessionId, toolCallId };
  }
  async forward(context, serverId, request, res) {
    const requestId = generateId("mcp-http");
    const abandon = new AbortController();
    res.once("close", () => {
      if (!res.writableFinished)
        abandon.abort();
    });
    let stream2;
    const overflow = () => {
      abandon.abort();
      stream2?.end(jsonRpcError(request.id, BridgeErrorCode.resourceLimitExceeded, "MCP notification buffer overflow"));
    };
    const onNotification = (notification) => {
      if (abandon.signal.aborted)
        return;
      stream2 ??= new SseStream(res);
      const params = notification.params ? rewriteSubscriptionId(notification.params, requestId, request.id) : notification.params;
      stream2.write({
        jsonrpc: "2.0",
        method: notification.method,
        ...params === void 0 ? {} : { params }
      });
      if (res.writableLength > this.maxBufferedResponseBytes)
        overflow();
    };
    const attribution = await this.resolveAttribution(context, serverId, request, abandon.signal);
    if (!attribution)
      return;
    let terminal;
    try {
      const outcome = await this.caller.request(context, serverId, request.method, request.params, { requestId, signal: abandon.signal, onNotification, ...attribution });
      terminal = projectOutcome(outcome, request, requestId);
    } catch (error2) {
      terminal = projectBindingError(error2, request.id);
    }
    if (abandon.signal.aborted)
      return;
    if (stream2) {
      stream2.end(terminal);
    } else {
      const body = JSON.stringify(terminal);
      res.writeHead(terminalStatus(terminal), {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(body)
      });
      res.end(body);
    }
  }
};
function parseRequest(body, req) {
  let value;
  try {
    value = JSON.parse(body);
  } catch {
    return { status: 400, id: null, code: -32700, message: "Parse error" };
  }
  const object2 = isJsonObject(value) ? value : void 0;
  const rawId = object2?.id;
  const id = validRequestId(rawId) ? rawId : null;
  const reject = (code, message, status = 400, data) => ({ status, id, code, message, data });
  if (!object2 || object2.jsonrpc !== "2.0" || Object.hasOwn(object2, "result") || Object.hasOwn(object2, "error") || id === null) {
    return reject(-32600, "Expected one JSON-RPC request; batches, notifications and client responses are unsupported");
  }
  const method = object2.method;
  if (typeof method !== "string")
    return reject(-32600, "Missing method");
  if (object2.params !== void 0 && !isJsonObject(object2.params)) {
    return reject(-32602, "Parameters must be an object");
  }
  const params = object2.params;
  const meta = isJsonObject(params?._meta) ? params._meta : void 0;
  const metadataVersion = meta?.[MCP_META_PROTOCOL_VERSION];
  if (typeof metadataVersion !== "string") {
    return reject(-32602, `params._meta must contain ${MCP_META_PROTOCOL_VERSION} as a string`);
  }
  const version2 = singleHeader(req, "mcp-protocol-version");
  if (version2 !== metadataVersion) {
    return reject(-32020, "HeaderMismatch: MCP-Protocol-Version does not match params._meta");
  }
  if (version2 !== MCP_PROTOCOL_VERSION) {
    return reject(-32022, "Unsupported protocol version", 400, {
      supported: [MCP_PROTOCOL_VERSION],
      requested: version2
    });
  }
  if (!isJsonObject(meta?.[MCP_META_CLIENT_CAPABILITIES])) {
    return reject(-32602, `params._meta must contain ${MCP_META_CLIENT_CAPABILITIES} as an object`);
  }
  if (singleHeader(req, "mcp-method") !== method) {
    return reject(-32020, "HeaderMismatch: Mcp-Method does not match method");
  }
  if (method === "tools/call" || method === "prompts/get" || method === "resources/read") {
    const name = method === "resources/read" ? params?.uri : params?.name;
    if (typeof name !== "string") {
      return reject(-32602, "Missing params.name or params.uri");
    }
    if (!matchesMirror(singleHeader(req, "mcp-name"), name)) {
      return reject(-32020, "HeaderMismatch: Mcp-Name does not match request");
    }
  }
  if (Object.keys(req.headers).some((key) => key.startsWith("mcp-param-"))) {
    return reject(-32020, "HeaderMismatch: Mcp-Param headers are not supported by this adapter");
  }
  if (method === "initialize" || method.startsWith("notifications/")) {
    return reject(-32601, "Method not found", 404);
  }
  return { id, method, params };
}
function projectOutcome(outcome, request, requestId) {
  if ("error" in outcome) {
    return { jsonrpc: "2.0", id: request.id, error: outcome.error };
  }
  let result = outcome.result;
  if (request.method === "tools/list")
    result = stripHeaderAnnotations(result);
  if (isJsonObject(result)) {
    result = rewriteSubscriptionId(result, requestId, request.id);
  }
  return { jsonrpc: "2.0", id: request.id, result };
}
function projectBindingError(error2, id) {
  if (error2 instanceof RequestError && error2.code === McpBindingErrorCode.invalidParams) {
    const reason = refusalReason(error2);
    return jsonRpcError(id, BridgeErrorCode.requestFailed, "The MCP server refused this request before running it. " + (reason === "" ? "" : `Reason: ${reason}. `) + "Changing the tool arguments will not help.");
  }
  if (!(error2 instanceof RequestError)) {
    return jsonRpcError(id, BridgeErrorCode.requestFailed, "MCP binding failure");
  }
  let code;
  switch (error2.code) {
    case McpBindingErrorCode.overloaded:
      code = BridgeErrorCode.resourceLimitExceeded;
      break;
    case McpBindingErrorCode.resourceNotFound:
      code = BridgeErrorCode.serverUnavailable;
      break;
    case McpBindingErrorCode.requestCancelled:
      code = McpBindingErrorCode.requestCancelled;
      break;
    default:
      code = BridgeErrorCode.requestFailed;
  }
  return jsonRpcError(id, code, error2.message);
}
function refusalReason(error2) {
  const stated = typeof error2.data === "string" && error2.data.trim() !== "" ? error2.data : error2.message.trim() === "Invalid params" ? "" : error2.message.replace(/^\s*Invalid params: /, "");
  return stated.trim().replace(/\.$/, "");
}
function terminalStatus(terminal) {
  const code = isJsonObject(terminal) ? terminal.error?.code : void 0;
  switch (code) {
    case -32020:
    case -32021:
    case -32022:
    case -32602:
      return 400;
    case -32601:
      return 404;
    default:
      return 200;
  }
}
function rewriteSubscriptionId(payload, requestId, httpId) {
  const meta = payload._meta;
  if (!isJsonObject(meta) || meta[MCP_META_SUBSCRIPTION_ID] !== requestId) {
    return payload;
  }
  return { ...payload, _meta: { ...meta, [MCP_META_SUBSCRIPTION_ID]: httpId } };
}
var SseStream = class {
  res;
  keepalive;
  constructor(res) {
    this.res = res;
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      "x-accel-buffering": "no"
    });
    this.keepalive = setInterval(() => res.write(": keepalive\n\n"), SSE_KEEPALIVE_MS);
    res.once("close", () => clearInterval(this.keepalive));
  }
  write(message) {
    if (this.res.writableEnded)
      return;
    this.res.write(`event: message
data: ${JSON.stringify(message)}

`);
  }
  end(message) {
    this.write(message);
    clearInterval(this.keepalive);
    if (!this.res.writableEnded)
      this.res.end();
  }
};
function jsonRpcError(id, code, message, data) {
  return {
    jsonrpc: "2.0",
    ...id === null ? {} : { id },
    error: { code, message, ...data === void 0 ? {} : { data } }
  };
}
function sendJsonRpcError(res, status, id, code, message, headers = {}, data) {
  const body = JSON.stringify(jsonRpcError(id, code, message, data));
  res.writeHead(status, {
    ...headers,
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body)
  });
  res.end(body);
}
function serverRoute(serverId) {
  return `mcp-${Buffer.from(serverId, "utf8").toString("base64url")}`;
}
function parseServerRoute(route) {
  if (route.length > 4096 || !route.startsWith("mcp-"))
    return void 0;
  const serverId = Buffer.from(route.slice(4), "base64url").toString("utf8");
  return serverRoute(serverId) === route ? serverId : void 0;
}
function mac(secret, serverId) {
  return createHmac("sha256", secret).update(HMAC_CONTEXT).update(serverId, "utf8").digest();
}
function authorized(header, secret, serverId) {
  const [scheme, token, ...rest] = header?.split(" ") ?? [];
  if (scheme?.toLowerCase() !== "bearer" || !token || rest.length > 0) {
    return false;
  }
  const supplied = Buffer.from(token, "base64url");
  if (supplied.toString("base64url") !== token)
    return false;
  const expected = mac(secret, serverId);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
function headerCount(req, name) {
  let count = 0;
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    if (req.rawHeaders[i].toLowerCase() === name)
      count += 1;
  }
  return count;
}
function singleHeader(req, name) {
  const value = req.headers[name];
  return typeof value === "string" ? value : void 0;
}
function validOrigin(req) {
  const origin = req.headers.origin;
  if (origin === void 0)
    return true;
  const host = req.headers.host;
  return host !== void 0 && /^127\.0\.0\.1:\d{1,5}$/.test(host) && origin === `http://${host}`;
}
function positiveQuality(value) {
  const match = /^([01])(?:\.(\d{0,3}))?$/.exec(value);
  if (!match)
    return void 0;
  const fraction = match[2] ?? "";
  if (match[1] === "1")
    return /^0*$/.test(fraction) ? true : void 0;
  return /[1-9]/.test(fraction);
}
function acceptsJsonAndSse(accept) {
  let json = false;
  let sse = false;
  for (const item of (accept ?? "").split(",")) {
    const [media = "", ...parameters] = item.split(";");
    let quality;
    for (const parameter of parameters) {
      const [key, value] = parameter.split("=", 2);
      if (key?.trim().toLowerCase() !== "q")
        continue;
      const positive = positiveQuality(value?.trim() ?? "");
      if (positive === void 0 || quality !== void 0)
        return false;
      quality = positive;
    }
    if (quality === false)
      continue;
    const type = media.trim().toLowerCase();
    json ||= type === "application/json";
    sse ||= type === "text/event-stream";
  }
  return json && sse;
}
function matchesMirror(header, body) {
  if (header === void 0)
    return false;
  const sentinel = /^=\?base64\?(.*)\?=$/.exec(header);
  if (!sentinel)
    return header === body;
  const encoded = sentinel[1];
  const decoded = Buffer.from(encoded, "base64");
  return decoded.toString("base64") === encoded && decoded.equals(Buffer.from(body, "utf8"));
}
function validRequestId(id) {
  return typeof id === "string" || Number.isSafeInteger(id);
}
function positiveInteger(name, value) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
  return value;
}

// src/acp/adapters/acp.ts
var SessionMcp = class extends McpOverAcpCaller {
  bridge = new McpOverAcpHttpBridge(this);
  routes = /* @__PURE__ */ new Map();
  pending = /* @__PURE__ */ new Map();
  connection;
  constructor(connection) {
    super();
    this.connection = connection;
  }
  binder({ requestId, method, params, signal: setupSignal }) {
    const existingId = method === "session/load" || method === "session/resume" ? params.sessionId : void 0;
    if (existingId && [...this.pending.values()].some((setup) => setup.sessionId === existingId)) {
      throw RequestError.invalidParams("Session restoration already in progress");
    }
    return async (servers) => {
      const { client } = this.connection;
      const signal = AbortSignal.any([this.connection.signal, setupSignal]);
      signal.throwIfAborted();
      if (this.pending.has(requestId)) throw RequestError.invalidParams("Duplicate MCP setup request");
      const controller = new AbortController();
      const scope = { signal: controller.signal };
      const endpoints = /* @__PURE__ */ new Map();
      const ids = [];
      const revoke = () => {
        if (controller.signal.aborted) return;
        signal.removeEventListener("abort", revoke);
        if (this.pending.get(requestId)?.confirm === confirm) this.pending.delete(requestId);
        for (const id of ids) this.routes.delete(id);
        controller.abort(signal.reason);
      };
      const confirm = (result) => {
        const id = existingId ?? (result && typeof result === "object" && "sessionId" in result ? result.sessionId : void 0);
        if (result == null || typeof id !== "string" || !id) return revoke();
        scope.sessionId = id;
      };
      this.pending.set(requestId, { sessionId: existingId, confirm });
      signal.addEventListener("abort", revoke, { once: true });
      try {
        for (const { name, serverId } of servers) {
          const id = randomUUID9();
          const endpoint = await this.bridge.toHttp(client, { type: "acp", name, serverId: id });
          scope.signal.throwIfAborted();
          ids.push(id);
          this.routes.set(id, { serverId, scope });
          endpoints.set(name, endpoint);
        }
        return { endpoints, signal: scope.signal, revoke };
      } catch (error2) {
        revoke();
        throw error2;
      }
    };
  }
  /** Returning from a handler is too early: wait for the actual setup response write. */
  sent(id, result) {
    const confirm = this.pending.get(id)?.confirm;
    this.pending.delete(id);
    confirm?.(result);
  }
  async request(context, id, method, params, options = {}) {
    const route = this.routes.get(id);
    if (!route) throw new RequestError(-32002, "MCP binding closed");
    const { scope, serverId } = route;
    if (!scope.sessionId && method !== "server/discover" && method !== "tools/list") {
      throw new RequestError(-32602, "MCP session not active");
    }
    const signal = options.signal ? AbortSignal.any([scope.signal, options.signal]) : scope.signal;
    signal.throwIfAborted();
    let abort;
    const cancelled = new Promise((_, reject) => {
      abort = () => reject(RequestError.requestCancelled());
      signal.addEventListener("abort", abort, { once: true });
    });
    try {
      const response = super.request(context, serverId, method, params, {
        ...options,
        signal,
        sessionId: scope.sessionId,
        onNotification: (notification) => {
          if (!signal.aborted) options.onNotification?.(notification);
        }
      });
      return await Promise.race([response, cancelled]);
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }
};

// src/acp/adapters/request.ts
async function wireRequest(request) {
  try {
    return await request;
  } catch (error2) {
    if (error2 instanceof AgentError) throw new RequestError(error2.code, error2.message, error2.data);
    throw error2;
  }
}

// src/acp/adapters/v1/wire.ts
function configOption(option) {
  const { configId, ...rest } = option;
  return { ...rest, id: configId };
}
function sessionResponse(response) {
  const { configOptions, ...rest } = response;
  return { ...rest, ...configOptions === void 0 ? {} : { configOptions: configOptions?.map(configOption) ?? null } };
}
function promptResponse(result) {
  return { stopReason: result.stopReason, ...result.usage ? { usage: result.usage } : {} };
}
function terminalFields(terminal, id, meta) {
  return {
    ...terminal.cwd !== void 0 ? { content: [{ type: "terminal", terminalId: id }] } : {},
    _meta: {
      ...meta,
      ...terminal.cwd !== void 0 ? { terminal_info: { terminal_id: id, cwd: terminal.cwd } } : {},
      ...terminal.data ? { terminal_output: { terminal_id: id, data: terminal.data } } : {},
      ...terminal.exitCode !== void 0 ? { terminal_exit: { terminal_id: id, exit_code: terminal.exitCode, signal: null } } : {}
    }
  };
}
function wireContent(item) {
  if (item.type !== "diff") return item;
  const { absolutePath, ...rest } = item;
  return rest;
}
function tagged(event) {
  const { type, ...rest } = event;
  return { ...rest, sessionUpdate: event.type };
}
function translateUpdate(rawEvent) {
  const { targetSessionId: _targetSessionId, ...event } = rawEvent;
  if (event.type === "turn_state" || event.type === "user_message") return null;
  if (event.type === "config_option_update") {
    const { type, configOptions, ...rest } = event;
    return { ...rest, sessionUpdate: type, configOptions: configOptions.map(configOption) };
  }
  switch (event.type) {
    case "user_message_chunk":
      return tagged(event);
    case "agent_message_chunk":
      return tagged(event);
    case "agent_thought_chunk":
      return tagged(event);
    case "tool_call": {
      const { type, terminal, content, ...rest } = event;
      return {
        ...rest,
        sessionUpdate: type,
        ...content === void 0 ? {} : { content: content.map(wireContent) },
        ...terminal ? terminalFields(terminal, event.toolCallId, event._meta) : {}
      };
    }
    case "tool_call_update": {
      const { type, terminal, content, sessionId, ...rest } = event;
      if (sessionId != null && !rawEvent.targetSessionId) {
        const previous = rest._meta ?? {};
        rest._meta = { ...previous, subagent: { ...previous.subagent ?? {}, sessionId } };
      }
      return {
        ...rest,
        sessionUpdate: type,
        ...content === void 0 ? {} : { content: content === null ? null : content.map(wireContent) },
        ...terminal ? terminalFields(terminal, event.toolCallId, event._meta) : {}
      };
    }
    case "available_commands_update":
      return tagged(event);
    case "current_mode_update":
      return tagged(event);
    case "session_info_update":
      return tagged(event);
    case "usage_update":
      return tagged(event);
    case "notice":
      return tagged(event);
    case "plan":
      return tagged(event);
    case "plan_update":
      return tagged(event);
    case "plan_removed":
      return tagged(event);
    case "compaction_summary_chunk":
      return tagged(event);
    case "compaction_update":
      return tagged(event);
    case "tool_call_content_chunk": {
      if (event._meta == null) return null;
      return { sessionUpdate: "tool_call_update", toolCallId: event.toolCallId, content: [wireContent(event.content)], _meta: event._meta };
    }
    case "subagent":
      return null;
    // Native v2 subagent association has no v1 variant.
    default:
      return null;
  }
}

// src/acp/adapters/v1/connection.ts
function createV1AcpClient(client, signal, resolveSessionId) {
  return {
    signal,
    sessionUpdate: async ({ sessionId, update }) => {
      const translated = translateUpdate(update);
      if (translated) await client.notify(methods.client.session.update, { sessionId, update: translated });
    },
    requestPermission: (params) => client.request(methods.client.session.requestPermission, { ...params, sessionId: resolveSessionId(params.sessionId) }),
    createElicitation: (params) => client.request(methods.client.elicitation.create, { ...params, sessionId: resolveSessionId(params.sessionId) })
  };
}
function sessionRequest(ctx, mcp) {
  const { configOptions, ...rest } = ctx.params;
  return { ...rest, bindMcp: mcp.binder(ctx) };
}
function buildV1App(onAgent) {
  let agent3;
  let mcp;
  return agent().onConnect((context) => {
    agent3 = new PiAcpAgent(createV1AcpClient(context.client, context.signal, (sessionId) => agent3?.rootSessionIdFor(sessionId) ?? sessionId));
    mcp = new SessionMcp(context);
    onAgent(agent3, mcp);
  }).onNotification(methods.agent.mcp.message, (ctx) => mcp.handleNotification(ctx)).onRequest(methods.agent.initialize, async (ctx) => {
    const capabilities2 = ctx.params.clientCapabilities ?? {};
    const agentInfo = await wireRequest(agent3.initialize(capabilities2));
    const authStatus = { kind: "api_key", label: "pi", detail: "provider credentials managed by pi" };
    const response = {
      protocolVersion: PROTOCOL_VERSION,
      agentInfo,
      authMethods: getAuthMethods({
        supportsTerminalAuthMeta: capabilities2._meta?.["terminal-auth"] === true
      }),
      agentCapabilities: {
        loadSession: true,
        mcpCapabilities: { http: true, sse: false, acp: true },
        promptCapabilities: {
          image: true,
          audio: false,
          embeddedContext: process.env.PI_ACP_ENABLE_EMBEDDED_CONTEXT === "true"
        },
        sessionCapabilities: { list: {}, delete: {}, resume: {}, close: {}, fork: {} },
        _meta: { authStatus }
      }
    };
    setTimeout(() => {
      void ctx.client.notify("_auth/status_update", { authStatus }).catch(() => {
      });
    }, 0);
    return response;
  }).onRequest(methods.agent.authenticate, () => ({})).onRequest(methods.agent.providers.list, () => ({ providers: [] })).onRequest(methods.agent.session.new, async (ctx) => sessionResponse(await wireRequest(agent3.newSession(sessionRequest(ctx, mcp))))).onRequest(methods.agent.session.load, async (ctx) => sessionResponse(await wireRequest(agent3.loadSession(sessionRequest(ctx, mcp))))).onRequest(methods.agent.session.resume, async (ctx) => sessionResponse(await wireRequest(agent3.resumeSession(sessionRequest(ctx, mcp))))).onRequest(methods.agent.session.close, (ctx) => wireRequest(agent3.closeSession(ctx.params))).onRequest(methods.agent.session.list, (ctx) => wireRequest(agent3.listSessions(ctx.params))).onRequest(methods.agent.session.delete, (ctx) => wireRequest(agent3.deleteSession(ctx.params))).onRequest(methods.agent.session.fork, async (ctx) => sessionResponse(await wireRequest(agent3.forkSession(sessionRequest(ctx, mcp))))).onRequest(methods.agent.session.setMode, (ctx) => wireRequest(agent3.setSessionMode(ctx.params))).onRequest(methods.agent.session.setConfigOption, async (ctx) => {
    const response = await wireRequest(agent3.setSessionConfigOption(ctx.params));
    return { ...response, configOptions: response.configOptions.map(configOption) };
  }).onRequest(methods.agent.session.prompt, async (ctx) => promptResponse(await wireRequest(agent3.prompt(ctx.params, ctx.signal)))).onNotification(methods.agent.session.cancel, (ctx) => agent3.cancel(ctx.params));
}

// src/acp/adapters/v2/wire.ts
import { randomUUID as randomUUID10 } from "node:crypto";
import { isAbsolute as isAbsolute6 } from "node:path";
function capabilities() {
  return {
    session: {
      prompt: {
        image: {},
        ...process.env.PI_ACP_ENABLE_EMBEDDED_CONTEXT === "true" ? { embeddedContext: {} } : {}
      },
      mcp: { stdio: {}, http: {}, acp: {} },
      delete: {},
      fork: {},
      status: {},
      options: {},
      title: {}
    }
  };
}
function clientCapabilities(value = {}) {
  return {
    ...value,
    auth: { terminal: value.auth?.terminal != null },
    // v2 notices and compaction updates no longer require opt-in capability flags.
    session: { notices: {}, compaction: {} }
  };
}
function sessionRequest2(params) {
  assertSupportedMcpServers(params.mcpServers, capabilities().session?.mcp);
  return {
    cwd: params.cwd,
    configOptions: params.configOptions,
    additionalDirectories: params.additionalDirectories,
    mcpServers: (params.mcpServers ?? []).map((server2) => {
      if (McpServer.isStdio(server2)) {
        const { type, ...rest } = server2;
        return { ...rest, args: server2.args ?? [], env: server2.env ?? [] };
      }
      if (McpServer.isAcp(server2)) return server2;
      if (McpServer.isHttp(server2)) return { ...server2, headers: server2.headers ?? [] };
      throw RequestError.invalidParams("Unsupported MCP transport");
    }),
    _meta: params._meta
  };
}
function promptRequest(params) {
  return {
    ...params,
    prompt: params.prompt.map((block) => {
      if (ContentBlock.isText(block) || ContentBlock.isImage(block) || ContentBlock.isAudio(block) || ContentBlock.isResourceLink(block) || ContentBlock.isResource(block)) {
        const { annotations, ...rest } = block;
        return { ...rest, ...annotations === void 0 ? {} : { annotations: annotations === null ? null : {
          ...annotations,
          audience: annotations.audience == null ? annotations.audience : annotations.audience.filter((role) => role === "user" || role === "assistant")
        } } };
      }
      throw RequestError.invalidParams("Unsupported prompt content type");
    })
  };
}
function configRequest(params) {
  if (!SetSessionConfigOptionRequest.isId(params)) {
    throw RequestError.invalidParams("Pi config options require an id value");
  }
  return { sessionId: params.sessionId, configId: params.configId, value: params.value };
}
function toolContent(content) {
  if (content == null) return content;
  return content.flatMap((item) => {
    if (item.type !== "diff") return [item];
    const { oldText, newText, _meta } = item;
    const path = item.absolutePath ?? item.path;
    const text3 = { type: "content", content: { type: "text", text: path + "\nBefore:\n" + (oldText ?? "") + "\nAfter:\n" + newText } };
    if (!isAbsolute6(path)) return [text3];
    const change = oldText == null ? { operation: "add", path } : { operation: "modify", path };
    if (/[^\x21\x23-\x5b\x5d-\x7e]/.test(path) || /[\0]/.test((oldText ?? "") + newText)) {
      return [{ type: "diff", changes: [change], ..._meta === void 0 ? {} : { _meta } }, text3];
    }
    const lines = (value) => value === "" ? [] : value.replace(/\n$/, "").split("\n");
    const before = lines(oldText ?? "");
    const after = lines(newText);
    const body = (value, rows, sign) => rows.map((line) => sign + line + "\n").join("") + (value && !value.endsWith("\n") ? "\\ No newline at end of file\n" : "");
    const patch = "diff --git " + path + " " + path + "\n" + (oldText == null ? "new file mode 100644\n" : "") + (before.length || after.length ? "--- " + (oldText == null ? "/dev/null" : path) + "\n+++ " + path + "\n@@ -" + (before.length ? 1 : 0) + "," + before.length + " +" + (after.length ? 1 : 0) + "," + after.length + " @@\n" + body(oldText ?? "", before, "-") + body(newText, after, "+") : "");
    return [{
      type: "diff",
      changes: [change],
      patch: { format: "git_patch", text: patch },
      ..._meta === void 0 ? {} : { _meta }
    }];
  });
}
function toolCall(call) {
  const { content, ...rest } = call;
  return { ...rest, ...content === void 0 ? {} : { content: toolContent(content) } };
}
function permissionRequest(params) {
  const { toolCall: call, ...rest } = params;
  return { ...rest, title: call.title ?? "Pi permission request", subject: { type: "tool_call", toolCall: toolCall(call) } };
}
function permissionResponse(response) {
  return { outcome: RequestPermissionOutcome.isSelected(response.outcome) ? response.outcome : { outcome: "cancelled" } };
}
function elicitationResponse(response) {
  if (CreateElicitationResponse.isAccept(response) || CreateElicitationResponse.isDecline(response) || CreateElicitationResponse.isCancel(response)) return response;
  return { action: "cancel" };
}
function terminalUpdates(event) {
  if (event.type !== "tool_call" && event.type !== "tool_call_update" || !event.terminal) return [];
  const { cwd, data, exitCode } = event.terminal;
  const terminalId = event.toolCallId;
  const meta = event._meta === void 0 ? {} : { _meta: event._meta };
  const updates = [];
  if (cwd !== void 0) updates.push({ sessionUpdate: "terminal_update", terminalId, cwd, ...meta });
  if (data) updates.push({ sessionUpdate: "terminal_output_chunk", terminalId, data: Buffer.from(data).toString("base64"), ...meta });
  if (exitCode !== void 0) updates.push({ sessionUpdate: "terminal_update", terminalId, exitStatus: { exitCode }, ...meta });
  return updates;
}
function tagged2(event) {
  const { type, ...rest } = event;
  return { ...rest, sessionUpdate: event.type };
}
function translateUpdate2(rawEvent, nextMessageId = randomUUID10) {
  const { targetSessionId: _targetSessionId, ...event } = rawEvent;
  switch (event.type) {
    case "plan": {
      const { type, entries, ...rest } = event;
      return { ...rest, sessionUpdate: "plan_update", plan: { type: "items", planId: "plan", entries } };
    }
    case "plan_update":
      return tagged2(event);
    case "plan_removed":
      return tagged2(event);
    case "replay_complete":
      return tagged2(event);
    case "compaction_summary_chunk":
      return tagged2(event);
    case "current_mode_update":
      return null;
    case "session_message":
      return tagged2(event);
    case "session_message_chunk":
      return tagged2(event);
    case "turn_state": {
      if (event.state === "running") {
        const { type: type2, ...rest2 } = event;
        return { ...rest2, sessionUpdate: "state_update" };
      }
      const { type, stopReason, error: error2, ...rest } = event;
      switch (stopReason) {
        case "end_turn":
          return { ...rest, stopReason, sessionUpdate: "state_update" };
        case "max_tokens":
          return { ...rest, stopReason, sessionUpdate: "state_update" };
        case "max_turn_requests":
          return { ...rest, stopReason, sessionUpdate: "state_update" };
        case "refusal":
          return { ...rest, stopReason, sessionUpdate: "state_update" };
        case "cancelled":
          return { ...rest, stopReason, sessionUpdate: "state_update" };
        case "error":
          return { ...rest, stopReason, ...error2 === void 0 ? {} : { error: error2 }, sessionUpdate: "state_update" };
        default:
          return { ...rest, ...stopReason === null ? { stopReason } : {}, sessionUpdate: "state_update" };
      }
    }
    case "agent_message":
      return tagged2(event);
    case "agent_thought":
      return tagged2(event);
    case "subagent": {
      const { type, state, stopReason, error: error2, background, ...rest } = event;
      const update = { ...rest };
      if (state === null) {
        update.state = null;
      } else if (state !== void 0) {
        update.state = state === "running" ? { state: "running", ...background === void 0 ? {} : { background } } : {
          state: "idle",
          ...stopReason ? { stopReason } : {},
          ...stopReason === "error" && error2 !== void 0 ? { error: error2 } : {},
          ...background === void 0 ? {} : { background }
        };
      }
      return { sessionUpdate: "subagent_update", ...update };
    }
    case "tool_call_content_chunk":
      return { toolCallId: event.toolCallId, content: toolContent([event.content])?.[0], sessionUpdate: "tool_call_content_chunk", ...event._meta === void 0 ? {} : { _meta: event._meta } };
    case "user_message_chunk":
    case "agent_message_chunk":
    case "agent_thought_chunk": {
      const { type, ...rest } = event;
      const chunk = { ...rest, messageId: event.messageId ?? nextMessageId() };
      switch (type) {
        case "user_message_chunk":
          return { ...chunk, sessionUpdate: type };
        case "agent_message_chunk":
          return { ...chunk, sessionUpdate: type };
        case "agent_thought_chunk":
          return { ...chunk, sessionUpdate: type };
      }
    }
    case "tool_call":
    case "tool_call_update": {
      const { type, terminal, sessionId, ...rest } = event;
      const child = typeof sessionId === "string" && sessionId ? sessionId : null;
      const content = child == null ? toolContent(rest.content) : [...toolContent(rest.content) ?? [], { type: "session", sessionId: child }];
      const { content: _, ...call } = rest;
      return {
        ...call,
        sessionUpdate: "tool_call_update",
        ...content === void 0 ? {} : { content },
        ...terminal?.cwd === void 0 ? {} : { content: [{ type: "terminal", terminalId: event.toolCallId }] }
      };
    }
    case "available_commands_update": {
      const { type, availableCommands, ...rest } = event;
      return { ...rest, sessionUpdate: type, availableCommands: availableCommands.map((command) => {
        const { input: input2, ...rest2 } = command;
        return { ...rest2, type: "command", ...input2 === void 0 ? {} : { input: input2 === null ? null : { ...input2, type: "text" } } };
      }) };
    }
    case "config_option_update":
      return tagged2(event);
    case "user_message":
      return tagged2(event);
    case "session_info_update":
      return tagged2(event);
    case "usage_update":
      return tagged2(event);
    case "notice":
      return tagged2(event);
    case "compaction_update":
      return tagged2(event);
  }
}

// src/acp/adapters/v2/connection.ts
function createV2AcpClient(client, signal) {
  return {
    signal,
    sessionUpdate: async ({ sessionId, update }) => {
      const targetSessionId = update.targetSessionId ?? sessionId;
      for (const terminal of terminalUpdates(update)) await client.notify(methods2.client.session.update, { sessionId: targetSessionId, update: terminal });
      const translated = translateUpdate2(update);
      if (translated) await client.notify(methods2.client.session.update, { sessionId: targetSessionId, update: translated });
    },
    requestPermission: async (params) => permissionResponse(await client.request(methods2.client.session.requestPermission, permissionRequest(params))),
    createElicitation: async (params) => elicitationResponse(await client.request(methods2.client.elicitation.create, params))
  };
}
function buildV2App(onAgent) {
  let agent3;
  let mcp;
  return agent2().onConnect((context) => {
    agent3 = new PiAcpAgent(createV2AcpClient(context.client, context.signal));
    mcp = new SessionMcp(context);
    onAgent(agent3, mcp);
  }).onNotification(methods2.agent.mcp.message, (ctx) => mcp.handleNotification(ctx)).onRequest(methods2.agent.initialize, async (ctx) => ({
    protocolVersion: PROTOCOL_VERSION2,
    info: await wireRequest(agent3.initialize(clientCapabilities(ctx.params.capabilities))),
    capabilities: capabilities()
  })).onRequest(methods2.agent.session.new, async (ctx) => {
    const { sessionId, configOptions } = await wireRequest(agent3.newSession({ ...sessionRequest2(ctx.params), bindMcp: mcp.binder(ctx) }));
    return { sessionId, configOptions };
  }).onRequest(methods2.agent.session.list, (ctx) => wireRequest(agent3.listSessions(ctx.params))).onRequest(methods2.agent.session.delete, (ctx) => wireRequest(agent3.deleteSession(ctx.params))).onRequest(methods2.agent.session.fork, async (ctx) => {
    if (ctx.params.cursorId != null) throw RequestError.invalidParams("Fork cursors are not supported");
    const { sessionId, configOptions } = await wireRequest(agent3.forkSession({ ...sessionRequest2(ctx.params), bindMcp: mcp.binder(ctx), sessionId: ctx.params.sessionId }));
    return { sessionId, configOptions };
  }).onRequest(methods2.agent.session.resume, async (ctx) => {
    const { configOptions } = await wireRequest(agent3.resumeSession({ ...sessionRequest2(ctx.params), bindMcp: mcp.binder(ctx), sessionId: ctx.params.sessionId, replayFrom: ctx.params.replayFrom }));
    return { configOptions };
  }).onRequest(methods2.agent.session.close, (ctx) => wireRequest(agent3.closeSession(ctx.params))).onRequest(methods2.agent.session.options, (ctx) => wireRequest(agent3.sessionOptions(ctx.params, ctx.signal))).onRequest(methods2.agent.session.status, async (ctx) => {
    const { state, ...result } = await wireRequest(agent3.sessionStatus(ctx.params));
    return { ...result, ...state ? { state } : {} };
  }).onRequest(methods2.agent.session.setTitle, (ctx) => wireRequest(agent3.setSessionTitle(ctx.params))).onRequest(methods2.agent.session.setConfigOption, (ctx) => wireRequest(agent3.setSessionConfigOption(configRequest(ctx.params)))).onRequest(methods2.agent.session.prompt, async (ctx) => {
    const result = await wireRequest(agent3.prompt(promptRequest(ctx.params), ctx.signal));
    return { messageId: result.userMessageId };
  }).onNotification(methods2.agent.session.cancel, (ctx) => agent3.cancel(ctx.params));
}

// src/acp/connection.ts
function connectPiAgent(stream2) {
  let active;
  let mcp;
  const attach = (agent3, sessionMcp) => {
    active?.dispose();
    active = agent3;
    mcp = sessionMcp;
  };
  const dispose = () => {
    mcp?.connection.close();
    mcp = void 0;
    active?.dispose();
    active = void 0;
  };
  const writable = new WritableStream({
    async write(message) {
      const output2 = stream2.writable.getWriter();
      try {
        await output2.write(message);
      } catch (error2) {
        dispose();
        throw error2;
      } finally {
        output2.releaseLock();
      }
      if (!("method" in message)) mcp?.sent(message.id, "result" in message ? message.result : void 0);
    },
    close: () => stream2.writable.close(),
    abort: (reason) => stream2.writable.abort(reason)
  });
  const connection = agentProtocolRouter().withV1(buildV1App(attach)).withV2(buildV2App(attach)).connect({ readable: stream2.readable, writable });
  void connection.closed.then(dispose);
  return { dispose };
}

// src/acp/main.ts
var input = new WritableStream({
  write(chunk) {
    return new Promise((resolve8, reject) => {
      process.stdout.write(chunk, (err) => err ? reject(err) : resolve8());
    });
  }
});
var output = new ReadableStream({
  start(controller) {
    process.stdin.on("data", (chunk) => controller.enqueue(new Uint8Array(chunk)));
    process.stdin.on("end", () => controller.close());
    process.stdin.on("error", (err) => controller.error(err));
  }
});
var stream = ndJsonStream2(input, output);
var server = connectPiAgent(stream);
var shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    server.dispose();
  } catch {
  }
  await PiRpcProcess.shutdownChildren();
  process.exit(0);
}
process.on("disconnect", shutdown);
if (!process.connected) void shutdown();
process.stdin.on("end", shutdown);
process.stdin.on("close", shutdown);
process.stdin.resume();
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.stdout.on("error", shutdown);
