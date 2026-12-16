#!/usr/bin/env node
// Clarivex print agent: runs on the owner's Mac on the home network.
//
// Every few seconds it asks the deployed site for the next print job queued
// from the Admin page's Print panel, prints it with macOS's `lp` command, and
// reports the result back. It only makes outbound HTTPS requests, so nothing
// on the home network is exposed to the internet. No npm dependencies.
//
// Environment:
//   PRINT_AGENT_URL     The site, e.g. https://clarivex.app (required)
//   PRINT_AGENT_SECRET  Same value as PRINT_AGENT_SECRET on the site (required)
//   PRINTER_NAME        A queue name from `lpstat -p`; omit for the Mac's default printer
//   POLL_SECONDS        How often to check, default 5
//
// Run:  PRINT_AGENT_URL=... PRINT_AGENT_SECRET=... node scripts/print-agent.mjs
// Test the printer without the site:  node scripts/print-agent.mjs --test "hello"

import { spawn } from 'node:child_process';

const siteUrl = (process.env.PRINT_AGENT_URL || '').replace(/\/+$/, '');
const secret = process.env.PRINT_AGENT_SECRET || '';
const printerName = process.env.PRINTER_NAME || '';
const pollMs = Math.max(2, Number(process.env.POLL_SECONDS) || 5) * 1000;

function log(message) {
  console.log(`[${new Date().toISOString()}] ${message}`);
}

// Sends the text to the printer through CUPS (`lp`), on stdin so no shell
// ever sees it. Resolves once CUPS has accepted the job.
function printText(text) {
  return new Promise((resolve, reject) => {
    const args = ['-o', 'cpi=12', '-o', 'lpi=7', '-o', 'page-left=54', '-o', 'page-top=54'];
    if (printerName) args.unshift('-d', printerName);
    const lp = spawn('lp', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    lp.stdout.on('data', (chunk) => (output += chunk));
    lp.stderr.on('data', (chunk) => (output += chunk));
    lp.on('error', reject);
    lp.on('close', (code) => {
      if (code === 0) resolve(output.trim());
      else reject(new Error(output.trim() || `lp exited with code ${code}`));
    });
    lp.stdin.end(text.endsWith('\n') ? text : `${text}\n`);
  });
}

async function callSite(path, body) {
  const response = await fetch(`${siteUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-print-agent-secret': secret },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(15000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `${path} returned ${response.status}`);
  return data;
}

async function pollOnce() {
  const { job } = await callSite('/api/print-agent/claim');
  if (!job) return false;
  log(`Printing job ${job.id} (${job.text.length} characters)`);
  try {
    const result = await printText(job.text);
    log(`Job ${job.id} sent to printer: ${result}`);
    await callSite('/api/print-agent/complete', { id: job.id, ok: true });
  } catch (error) {
    log(`Job ${job.id} failed: ${error.message}`);
    await callSite('/api/print-agent/complete', { id: job.id, ok: false, error: error.message });
  }
  return true;
}

async function main() {
  if (process.argv[2] === '--test') {
    const text = process.argv.slice(3).join(' ') || 'Clarivex print agent test page';
    log(`Test print: ${await printText(text)}`);
    return;
  }

  if (!siteUrl || !secret) {
    console.error('Set PRINT_AGENT_URL and PRINT_AGENT_SECRET.');
    process.exit(1);
  }

  log(`Print agent started: ${siteUrl}, printer ${printerName || '(default)'}, every ${pollMs / 1000}s`);
  let lastError = '';
  for (;;) {
    try {
      // Drain everything queued before waiting again
      while (await pollOnce());
      if (lastError) log('Connection restored');
      lastError = '';
    } catch (error) {
      // Log a failure once, not on every poll, until it changes
      if (error.message !== lastError) log(`Poll failed: ${error.message}`);
      lastError = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
