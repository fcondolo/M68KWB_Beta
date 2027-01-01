/*
Amiga sprites: 8 hardware sprites, 16 pixels wide, 3 colours. Not emulated: collisions.

VERTICALLY (sprite DMA, bit 5 of DMACON). Once per line, for each sprite:
- first line after the vertical blank ($19), and line VSTOP: 2 words are read from SPRxPT and stored in SPRxPOS and SPRxCTL.
  This is how a sprite is reused down the screen: the next POS/CTL pair follows the last line of data.
  At least one empty line is needed between two uses, because the line VSTOP only reads POS/CTL.
- from VSTART to VSTOP-1: 2 words are read from SPRxPT and stored in SPRxDATA and SPRxDATB
- other lines: nothing is read
A pair of null words ends the list: VSTART and VSTOP are 0, a line that never comes.
SPRxPT moves forward each time something is read, so the copper has to set it again at every frame.

HORIZONTALLY. Writing SPRxDATA arms the sprite, writing SPRxCTL disarms it. When the beam reaches HSTART and the sprite is armed,
SPRxDATA and SPRxDATB are copied to a shift register and displayed. So:
- without DMA, a sprite written by the CPU or the copper is displayed on all the lines until SPRxCTL is written
- the copper can display a sprite several times on the same line, by changing SPRxPOS

COLOURS
- sprites 0-1 use colours 17-19, sprites 2-3: 21-23, sprites 4-5: 25-27, sprites 6-7: 29-31
- attached sprites (bit 7 of SPRxCTL of the odd sprite: 1, 3, 5 or 7): both sprites make one of 15 colours, 17-31

PRIORITY
- sprite 0 is in front of sprite 1, and so on
- BPLCON2: bits 0-2 for the playfield 1, 3-5 for the playfield 2 (or for the only playfield when dual playfield is off).
  The value is the number of pairs of sprites which are in front of this playfield: 0 = none, 4 = all of them, e.g:
     move.w #$0024,BPLCON2(a6)        ; all the sprites in front of the playfields

As on the real machine, sprites are only visible where bitplanes are displayed: the bitplane DMA must be on, with at least one bitplane.
*/

const SPRITES_FIRST_DMA_LINE = 25; // PAL
const SPRITES_REGS_START = 0x140;  // SPR0POS. For each sprite: POS, CTL, DATA, DATB
const SPRITES_REGS_END   = 0x180;

class AMIGA_Sprites {
    constructor() {
        let t = this;
        t.MAX_SPRT = 8;
        t.sprites = [];
        t.lineIsEmpty = true; // nothing to display on this line
        t.warned = false;
        for (let i = 0; i < t.MAX_SPRT; i++) {
            t.sprites[i] = {
                x: 0, y: 0, h: 0,       // decoded position
                vstop: 0,
                attached: false,        // bit 7 of SPRxCTL
                dmaActive: false,       // between VSTART and VSTOP
                armed: false,
                dataA: 0, dataB: 0,     // SPRxDATA, SPRxDATB
                shiftA: 0, shiftB: 0,   // what remains to display on this line
                pixels: 0               // number of pixels that remain to display on this line
            };
        }
    }

    /**
     * @param {number} sprpos - SPRxPOS control word (16 bits)
     * @param {number} sprctl - SPRxCTL control word (16 bits)
     * @returns {{x: number, y: number, h: number, vstop: number, attached: boolean}}
     */
    decode(sprpos, sprctl) {
        const x = ((sprpos & 0xff) << 1) | (sprctl & 1);                    // HSTART: bits 8-1 in POS, bit 0 in CTL
        const y = ((sprpos >>> 8) & 0xff) | ((sprctl & 4) << 6);            // VSTART: bits 7-0 in POS, bit 8 in CTL
        const vstop = ((sprctl >>> 8) & 0xff) | ((sprctl & 2) << 7);        // VSTOP: all in CTL
        return { x:x, y:y, h:vstop - y, vstop:vstop, attached:(sprctl & 0x80) != 0 };
    }

    isDMAEnabled() {
        // don't use AMIGA_getCustom(DMACONR), it will make the system believe the user waited for blitter
        return (AMIGA_customregs[DMACONR/2] & (1<<5)) != 0;
    }

    updatePosition(_index) {
        const reg = (SPRITES_REGS_START + _index * 8) / 2;
        Object.assign(this.sprites[_index], this.decode(AMIGA_customregs[reg], AMIGA_customregs[reg+1]));
    }

    // Called when the CPU, the copper or the sprite DMA writes in SPRxPOS, SPRxCTL, SPRxDATA or SPRxDATB
    onRegisterWritten(_reg, _value) {
        let t = this;
        const index = (_reg - SPRITES_REGS_START) >>> 3;
        const s = t.sprites[index];
        switch (_reg & 6) {
            case 0: t.updatePosition(index); break;
            case 2: t.updatePosition(index); s.armed = false; break;
            case 4: s.dataA = _value & 0xffff; s.armed = true; t.lineIsEmpty = false; break;
            case 6: s.dataB = _value & 0xffff; break;
        }
    }

    // Reads 2 words from SPRxPT and stores them in 2 registers
    readDMA(_index, _reg1, _reg2, _rasterY) {
        MACHINE.dma.sprite(_index, _rasterY);
        const ptr = SPR0PTH / 2 + _index * 2;
        const ram = MACHINE.ram;
        // Direct access to the RAM, as for bitplanes: the real machine has no memory protection
        const adrs = (((AMIGA_customregs[ptr] << 16) | AMIGA_customregs[ptr+1]) & 0xfffffe) >>> 0;
        const next = adrs + 4;
        AMIGA_customregs[ptr] = next >>> 16;
        AMIGA_customregs[ptr+1] = next & 0xffff;
        const base = SPRITES_REGS_START + _index * 8;
        const word1 = ((ram[adrs] << 8) | ram[adrs+1]) & 0xffff; // out of the RAM: undefined => 0
        const word2 = ((ram[adrs+2] << 8) | ram[adrs+3]) & 0xffff;
        AMIGA_customregs[(base + _reg1) / 2] = word1;
        this.onRegisterWritten(base + _reg1, word1);
        AMIGA_customregs[(base + _reg2) / 2] = word2;
        this.onRegisterWritten(base + _reg2, word2);
    }

    // Called once per frame, before the first visible line and after the copper instructions of the vertical blank
    onNewFrame(_firstVisibleLine) {
        let t = this;
        for (let i = 0; i < t.MAX_SPRT; i++) t.sprites[i].dmaActive = false;
        for (let y = SPRITES_FIRST_DMA_LINE; y < _firstVisibleLine; y++) t.onNewLine(y);
    }

    // Sprite DMA. rasterY: line of the beam (same unit as VSTART and VSTOP)
    onNewLine(rasterY) {
        let t = this;
        const DMAEnabled = t.isDMAEnabled();
        t.lineIsEmpty = true;
        for (let i = 0; i < t.MAX_SPRT; i++) {
            const s = t.sprites[i];
            s.pixels = 0;
            if (rasterY == s.y) s.dmaActive = true;
            if (rasterY == s.vstop || rasterY == SPRITES_FIRST_DMA_LINE) {
                s.dmaActive = false;
                if (DMAEnabled) t.readDMA(i, 0, 2, rasterY);     // SPRxPOS, SPRxCTL
            } else if (s.dmaActive && DMAEnabled)
                t.readDMA(i, 4, 6, rasterY);                     // SPRxDATA, SPRxDATB
            if (s.armed) t.lineIsEmpty = false;
        }
        if (!t.lineIsEmpty && !t.warned && (AMIGA_customregs[BPLCON0/2] & 0x7000) == 0) {
            t.warned = true;
            console.warn("Sprites are enabled but there are no bitplanes: the Amiga displays sprites only where there are bitplanes");
        }
    }

    // Called for each pixel of a line. hpos: position of the beam (same unit as HSTART)
    // Returns the index of the sprite colour (17 to 31), or 0. pair: receives the index of the pair of sprites (0 to 3)
    getPixel(hpos) {
        let t = this;
        let color = 0;
        for (let i = 0; i < t.MAX_SPRT; i += 2) {
            const even = t.nextPixel(t.sprites[i], hpos);
            const odd = t.nextPixel(t.sprites[i+1], hpos);
            if (color != 0 || (even | odd) == 0) continue; // a sprite with a lower index is in front
            t.pair = i >>> 1;
            if (t.sprites[i+1].attached) color = 16 + (odd << 2) + even;
            else color = 16 + t.pair * 4 + (even || odd);
        }
        return color;
    }

    nextPixel(s, hpos) {
        if (s.armed && hpos == s.x) {
            s.shiftA = s.dataA;
            s.shiftB = s.dataB;
            s.pixels = 16;
        }
        if (s.pixels <= 0) return 0;
        s.pixels--;
        const v = ((s.shiftA >>> 15) & 1) | ((s.shiftB >>> 14) & 2);
        s.shiftA <<= 1;
        s.shiftB <<= 1;
        return v;
    }

    // Tells if the pixel returned by getPixel is in front of the playfields.
    // pf1, pf2: true if this playfield has a pixel here (its colour is not 0). Without dual playfield, only pf2 is used
    isInFront(pf1, pf2) {
        const BPLCON2_Val = AMIGA_customregs[BPLCON2/2];
        if (pf1 && this.pair >= (BPLCON2_Val & 7)) return false;
        if (pf2 && this.pair >= ((BPLCON2_Val >>> 3) & 7)) return false;
        return true;
    }
}
