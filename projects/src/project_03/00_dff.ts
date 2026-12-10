export const hdl = `// This file is part of www.nand2tetris.org
// and the book "The Elements of Computing Systems"
// by Nisan and Schocken, MIT Press.
// File name: DFF.hdl

/**
 * Data Flip-Flop:
 * out(t+1) = in(t)
 */
CHIP DFF {
    IN in;
    OUT out;

    PARTS:
    BUILTIN DFF;
}`;

export const tst = `// This file is part of www.nand2tetris.org
// and the book "The Elements of Computing Systems"
// by Nisan and Schocken, MIT Press.
// File name: DFF.tst

load DFF.hdl,
compare-to DFF.cmp,
output-list time%S1.4.1 in out;

set in 0, tick, output;
tock, output;

set in 1, tick, output;
tock, output;

set in 0, tick, output;
tock, output;

set in 1, tick, output;
tock, output;

set in 1, tick, output;
tock, output;

set in 1, tick, output;
tock, output;

set in 0, tick, output;
tock, output;

set in 0, tick, output;
tock, output;

set in 1,tick, output;
tock, output;

set in 0, tick, output;
tock, output;`;

export const cmp = `| time |in |out|
| 0+   | 0 | 0 |
| 1    | 0 | 0 |
| 1+   | 1 | 0 |
| 2    | 1 | 1 |
| 2+   | 0 | 1 |
| 3    | 0 | 0 |
| 3+   | 1 | 0 |
| 4    | 1 | 1 |
| 4+   | 1 | 1 |
| 5    | 1 | 1 |
| 5+   | 1 | 1 |
| 6    | 1 | 1 |
| 6+   | 0 | 1 |
| 7    | 0 | 0 |
| 7+   | 0 | 0 |
| 8    | 0 | 0 |
| 8+   | 1 | 0 |
| 9    | 1 | 1 |
| 9+   | 0 | 1 |
| 10   | 0 | 0 |`;
