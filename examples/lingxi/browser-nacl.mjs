import {readFileSync} from 'node:fs'

// The browser and Ink consume the same pinned npm dependency as the server.
// Wrap the unmodified UMD file in an ES module, with no global exports.
export function browserNacl(){
  const source=readFileSync(new URL(import.meta.resolve('tweetnacl/nacl-fast.js')),'utf8')
  return 'const nacl = {};\n(function(module){\n'+source+'\n})({exports:nacl});\nexport default nacl;\n'
}
