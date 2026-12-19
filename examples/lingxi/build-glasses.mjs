import {cpSync,copyFileSync,mkdirSync,writeFileSync} from 'node:fs'
import {browserNacl} from './browser-nacl.mjs'

process.umask(0o077)
const dir='dist/Lingxi'
mkdirSync(dir,{recursive:true,mode:0o700})
cpSync('glasses',dir,{recursive:true})
copyFileSync('link.js',dir+'/link.js')
copyFileSync(process.env.LINGXI_INVITE_FILE||'run/desk/invite.js',dir+'/desk-invite.js')
writeFileSync(dir+'/nacl.js',browserNacl())
