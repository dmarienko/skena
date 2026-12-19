// - run: npx esbuild src/webview/canvas/chat/consoleLayout.ts --bundle --format=esm --outfile=tests/.build/consoleLayout.mjs && node --test tests/console-layout.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { INPUT_LINE_H, INPUT_MAX_LINES, MIN_CONSOLE_W, MIN_CONSOLE_H, CONSOLE_H_RESERVE, clampConsoleWidth, dragWidth, clampConsoleHeight, dragHeight, focusAreaBottom, inputHeight } from './.build/consoleLayout.mjs';

test('the input starts one line high', () => {
  assert.equal(inputHeight(0), INPUT_LINE_H);
  assert.equal(inputHeight(1), 20);
});

test('the input grows one line at a time', () => {
  assert.equal(inputHeight(3), 60);
});

test('the input stops at 8 lines (160 px)', () => {
  assert.equal(INPUT_MAX_LINES, 8);
  assert.equal(inputHeight(8), 160);
  assert.equal(inputHeight(30), 160);
});

test('a fractional line count from Monaco rounds to the nearest line', () => {
  assert.equal(inputHeight(2.02), 40);
});

test('the width stays between the minimum and the window less the side gutters', () => {
  assert.equal(clampConsoleWidth(1000, 1920), 1000);
  assert.equal(clampConsoleWidth(100, 1920), MIN_CONSOLE_W);
  assert.equal(clampConsoleWidth(5000, 1920), 1888);
});

test('a window narrower than the minimum gets its own width less the gutters', () => {
  assert.equal(clampConsoleWidth(760, 400), 368);
});

test('dragging an edge outward widens by twice the distance, since the console stays centred', () => {
  assert.equal(dragWidth(760, 50, 'right'), 860);
  assert.equal(dragWidth(760, -50, 'left'), 860);
  assert.equal(dragWidth(760, 50, 'left'), 660);
});

test('the area a focused node lands in ends at the console top, however tall the conversation is', () => {
  assert.equal(focusAreaBottom(1000, 930), 930);
  assert.equal(focusAreaBottom(1000, 500), 500);
  assert.equal(focusAreaBottom(1000, 300), 300);
});

test('a console over three quarters of the pane still leaves the top quarter', () => {
  assert.equal(focusAreaBottom(1000, 100), 250);
  assert.equal(focusAreaBottom(1000, -20), 250);
});

test('a console top below the pane leaves the whole pane', () => {
  assert.equal(focusAreaBottom(1000, 1200), 1000);
});

test('dragging the conversation\'s top edge up makes it taller, down makes it shorter', () => {
  assert.equal(dragHeight(300, -50), 350);
  assert.equal(dragHeight(300, 80), 220);
});

test('the conversation\'s height stays between its minimum and the window less the room kept for the input', () => {
  assert.equal(clampConsoleHeight(20, 1000), MIN_CONSOLE_H);
  assert.equal(clampConsoleHeight(450.4, 1000), 450);
  assert.equal(clampConsoleHeight(5000, 1000), 1000 - CONSOLE_H_RESERVE);
  // - a window too low for both: the minimum wins
  assert.equal(clampConsoleHeight(300, 200), MIN_CONSOLE_H);
});
