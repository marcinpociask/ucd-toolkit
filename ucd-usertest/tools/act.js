#!/usr/bin/env node
// One persona action. Usage: node act.js [--port 8421] <persona> <command> [arguments]
const args = process.argv.slice(2); let port = 8421;
if (args[0] === '--port') port = +args.splice(0, 2)[1];
const [who, ...command] = args;
if (!who || !command.length) { console.log('Usage: node act.js [--port 8421] <persona> <command> [arguments]\nCommands: start, look, tap, drag, type, key, scroll, back, wait, problem, done, giveup, answer'); process.exit(1); }
const req = require('http').request({ host: '127.0.0.1', port, path: '/act/' + encodeURIComponent(who), method: 'POST', headers: { 'x-ucd-usertest': '1', 'content-type': 'application/json' } }, res => { let d = ''; res.on('data', c => d += c).on('end', () => { console.log(d); process.exitCode = res.statusCode === 200 ? 0 : 1; }); });
req.on('error', e => { console.error('The test server does not answer: ' + e.message); process.exitCode = 1; });
req.end(JSON.stringify(command));
