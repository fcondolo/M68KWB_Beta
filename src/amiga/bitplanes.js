let DisplayDataFetchFirstPix = 0;
let DisplayDataFetchLastPix = 0;
let bitpane_bplCount = 0; // Beware, also used by TOOLBOX
let bitplaneAdrs = new Uint32Array(6);
let bitplaneMod = new Int16Array(6);
let bitplaneHScroll = new Uint16Array(6);
let bplHorizByteCount = 40;
let BPL_R, BPL_G, BPL_B;
// DMA enable through DMACON
let DMA_Bitplane = false;
let DMA_Copper = false;
let isHAMMode = false;
let isDualPlayfield = false;
let PF2PRI = false;
let BPL5DAT_val = 0;
let BPL6DAT_val = 0;
let DisplayFirstPixHPos = 129; // position of the first pixel of the bitplanes, in the unit used by sprites (HSTART)
const RASTER_FIRST_HPOS = 93; // position (same unit) of the first pixel that is drawn: the left border of the screen
let isHires = false;
let AMIGA_screenScaleX = 1; // width of a low resolution pixel in the picture: 2 as soon as high resolution is used

function useColorIndex(_index) {
	const color = AMIGA_customregs[COLOR0 / 2 + _index]; // tap directly into table to avoid calling AMIGA_getCustom() once per pixel...
	BPL_B = (color & 15) * 16;
	BPL_G = ((color >>> 4) & 15) * 16;
	BPL_R = ((color >>> 8) & 15) * 16;
}


// extra half-brite: colours 32 to 63 are colours 0 to 31 with half of the intensity
function useHalfBriteColorIndex(_index) {
	const color = (AMIGA_customregs[COLOR0 / 2 + _index - 32] >>> 1) & 0x777;
	BPL_B = (color & 15) * 16;
	BPL_G = ((color >>> 4) & 15) * 16;
	BPL_R = (color >>> 8) * 16;
}

// The picture has one pixel per low resolution pixel. High resolution needs two: converts the lines already drawn
function bitplanes_widenPicture(_data, _w, _h) {
	BACKBUF_CVS.width = _w * 2;
	BACKBUF_CTX.setTransform(2, 0, 0, 1, 0, 0); // what is drawn over the picture (debug, texts) keeps the same coordinates
	const wide = BACKBUF_CTX.getImageData(0, 0, _w * 2, _h);
	const src = new Uint32Array(_data.buffer), dst = new Uint32Array(wide.data.buffer);
	for (let i = 0; i < src.length; i++) dst[2 * i] = dst[2 * i + 1] = src[i];
	AMIGA_screenScaleX = 2;
	return wide;
}

function bitplanes_updateAllValues() {
	const DMACONVal = AMIGA_customregs[DMACONR/2]; // don't use AMIGA_getCustom(DMACONR), it will make the system believe the user waited for blitter
	if (((DMACONVal >>> 7) & 1) != 0)
		DMA_Copper = true;
	else
		DMA_Copper = false;
	if (((DMACONVal >>> 8) & 1) != 0)
		DMA_Bitplane = true;
	else
		DMA_Bitplane = false;

	let DIWSTRT_val = AMIGA_customregs[DIWSTRT/2];
	if (DIWSTRT_val != 0) {
		DisplayWindowStart_x = (DIWSTRT_val & 0xff) - RASTER_FIRST_HPOS;
		DisplayWindowStart_y = ((DIWSTRT_val >>> 8) & 0xff);
	}

	let DIWSTOP_val = AMIGA_customregs[DIWSTOP/2];
	if (DIWSTOP_val != 0) {
		DisplayWindowStop_x = 256 + (DIWSTOP_val & 0xff) - RASTER_FIRST_HPOS;
		DisplayWindowStop_y = ((DIWSTOP_val >>> 8) & 0xff);
		if ((DisplayWindowStop_y & (1<<7)) == 0) DisplayWindowStop_y += 256;
	}

	const BPLCON0_Val = AMIGA_customregs[BPLCON0/2];
	isHires = (BPLCON0_Val & 1<<15) != 0;

	let DDFSTRT_val = AMIGA_customregs[DDFSTRT/2];
	if (DDFSTRT_val != 0) {
		DisplayFirstPixHPos = (DDFSTRT_val & 0b11111100) * 2 + (isHires ? 9 : 17); // $38 in low resolution, $3c in high resolution: 129
		DisplayDataFetchFirstPix = DisplayFirstPixHPos - RASTER_FIRST_HPOS;
	}

	let DDFSTOP_val = AMIGA_customregs[DDFSTOP/2];
	if (DDFSTOP_val != 0) {
		// each unit of 8 cycles reads 16 pixels: 1 word per bitplane, 2 in high resolution
		const units = Math.ceil(((DDFSTOP_val & 0b11111100) - (DDFSTRT_val & 0b11111100)) / 8) + 1;
		DisplayDataFetchLastPix = DisplayDataFetchFirstPix + 16 * units;
		bplHorizByteCount = units * (isHires ? 4 : 2);
	}

	PLAYFIELD_LINES_COUNT = DisplayWindowStop_y - DisplayWindowStart_y;

	bitplaneAdrs[0] = (AMIGA_customregs[BPL1PTH/2] << 16) | AMIGA_customregs[BPL1PTL/2];
	bitplaneAdrs[1] = (AMIGA_customregs[BPL2PTH/2] << 16) | AMIGA_customregs[BPL2PTL/2];
	bitplaneAdrs[2] = (AMIGA_customregs[BPL3PTH/2] << 16) | AMIGA_customregs[BPL3PTL/2];
	bitplaneAdrs[3] = (AMIGA_customregs[BPL4PTH/2] << 16) | AMIGA_customregs[BPL4PTL/2];
	bitplaneAdrs[4] = (AMIGA_customregs[BPL5PTH/2] << 16) | AMIGA_customregs[BPL5PTL/2];
	bitplaneAdrs[5] = (AMIGA_customregs[BPL6PTH/2] << 16) | AMIGA_customregs[BPL6PTL/2];

	bitplaneMod[0] = AMIGA_customregs[BPL1MOD/2];
	bitplaneMod[1] = AMIGA_customregs[BPL2MOD/2];
	bitplaneMod[2] = AMIGA_customregs[BPL1MOD/2];
	bitplaneMod[3] = AMIGA_customregs[BPL2MOD/2];
	bitplaneMod[4] = AMIGA_customregs[BPL1MOD/2];
	bitplaneMod[5] = AMIGA_customregs[BPL2MOD/2];

	bitplaneHScroll[0] = AMIGA_customregs[BPLCON1/2] & 0x0f;
	bitplaneHScroll[1] = (AMIGA_customregs[BPLCON1/2] & 0xf0) >>> 4;
	if (isHires) { // the scrolling is given in low resolution pixels, from 0 to 7
		bitplaneHScroll[0] = (bitplaneHScroll[0] & 7) * 2;
		bitplaneHScroll[1] = (bitplaneHScroll[1] & 7) * 2;
	}
	bitplaneHScroll[2] = bitplaneHScroll[0];
	bitplaneHScroll[3] = bitplaneHScroll[1];
	bitplaneHScroll[4] = bitplaneHScroll[0];
	bitplaneHScroll[5] = bitplaneHScroll[1];

	let BPLCON2_Val = AMIGA_customregs[BPLCON2/2];
	if ((BPLCON2_Val & 1<<6) != 0)
		PF2PRI = true;
	else
		PF2PRI = false;

	bitpane_bplCount = (BPLCON0_Val >>> 12) & 7;
	if (bitpane_bplCount == 7) {
		BPL5DAT_val = AMIGA_customregs[BPL5DAT/2];
		BPL6DAT_val = AMIGA_customregs[BPL6DAT/2];
	}
	isHAMMode = (BPLCON0_Val & 1<<11) != 0 && !isHires;
	isDualPlayfield = (BPLCON0_Val & 1<<10) != 0;
}

let pf1Color, pf2Color; // colour of the current pixel in each playfield. pf1Color only, if there is a single playfield

// Reads a pixel of the bitplanes and sets BPL_R, BPL_G, BPL_B. _x: from the first pixel that is read (high resolution pixels if isHires)
function bitplanes_readPixel(_x, _bplReadY) {
	const bplW = MACHINE.bitplaneWeight, width = bplHorizByteCount * 8;
	// 7 bitplanes: 4 are read, bitplanes 5 and 6 repeat the 16 pixels stored in BPL5DAT and BPL6DAT
	const count = isHires ? Math.min(4, bitpane_bplCount) : bitpane_bplCount == 7 ? 4 : bitpane_bplCount;
	pf1Color = pf2Color = 0;
	for (let i = 0; i < count; i++) {
		const x = _x - bitplaneHScroll[i];
		if (x < 0 || x >= width || !bplW[i]) continue;
		if (MACHINE.ram[bitplaneAdrs[i] + _bplReadY[i] + (x >>> 3)] & (128 >>> (x & 7))) {
			if (!isDualPlayfield) pf1Color |= 1 << i;
			else if (i & 1) pf2Color |= 1 << (i >>> 1);
			else pf1Color |= 1 << (i >>> 1);
		}
	}
	if (bitpane_bplCount == 7 && !isDualPlayfield && !isHires) {
		const x5 = _x - bitplaneHScroll[4], x6 = _x - bitplaneHScroll[5]; // like the other bitplanes, empty before the first pixel and after the last one
		if (bplW[4] && x5 >= 0 && x5 < width && (BPL5DAT_val << (x5 & 15)) & 0x8000) pf1Color |= 16;
		if (bplW[5] && x6 >= 0 && x6 < width && (BPL6DAT_val << (x6 & 15)) & 0x8000) pf1Color |= 32;
	}

	if (isDualPlayfield) {
		if (pf2Color != 0 && (PF2PRI || pf1Color == 0)) useColorIndex(pf2Color + 8);
		else useColorIndex(pf1Color);
	} else if (isHAMMode && bitpane_bplCount >= 5) {
		const c = (pf1Color & 15) << 4;
		switch (pf1Color >>> 4) {
			case 0: useColorIndex(pf1Color); break;
			case 1: BPL_B = c; break;
			case 2: BPL_R = c; break;
			default: BPL_G = c; break;
		}
	} else if (pf1Color > 31) useHalfBriteColorIndex(pf1Color);
	else useColorIndex(pf1Color);
}

function bitplanes_update() {
	if (AMIGA_Chunky8 != null) {
		AMIGA_Chunky8_update();
		return;
	}

	const monitor = document.getElementById("OCSMonitorImage");
	const monitor_w = 483;
	const monitor_h = 470;
	const monitor_left_border_w = 57;
	const monitor_top_border_h = 62;
	const first_visible_copper_y = 0x1b; // 27
	const last_visible_copper_y = 0x37; // 55 (+ 256 = 311 ==> so 312 high total)
	const first_visible_bitplane_y = 0x2c; // 44 ==> 44-27 = 17 lines before bitplanes start
	BACKBUF_CTX.imageSmoothingEnabled = false;
	BACKBUF_CTX.drawImage(monitor, 0, 0, monitor_w, monitor_h, 0, 0, monitor_w, monitor_h);
	BACKBUF_CTX.imageSmoothingEnabled = false;
	let imgdata = BACKBUF_CTX.getImageData(0, 0, monitor_w * AMIGA_screenScaleX, monitor_h);
	PLATFORM_OFSX = (SIMU_DEFAULT_WIDTH - 320) / 2;
	PLATFORM_OFSY = (PAL_VIDEO_LINES_COUNT - 180) / 2;
	let data = imgdata.data;
	const drawPixel = (_r, _g, _b) => {
		data[d++] = _r; data[d++] = _g; data[d++] = _b; data[d++] = 255;
	};
	const drawLowresPixel = (_r, _g, _b) => {
		drawPixel(_r, _g, _b);
		if (AMIGA_screenScaleX == 2) drawPixel(_r, _g, _b);
	};

	bitplanes_updateAllValues();
	let bplReadY = new Int32Array(6);
	for (let i = 0; i < 6; i++) {
		bplReadY[i] = 0;
	}
	copperExecMove = 0;
	const bitplanesStartY = DisplayWindowStart_y;
	DEBUGPRIM.startScreenX = DisplayDataFetchFirstPix + monitor_left_border_w;
	DEBUGPRIM.startScreenY = bitplanesStartY + monitor_top_border_h - first_visible_copper_y;
	DEBUGPRIM.screenW = 320;
	DEBUGPRIM.screenH = PLAYFIELD_LINES_COUNT;
	// DRAW COLOR00 FOR THE TOP BORDER (0 to DisplayWindowStart_y)
	let rasterY = first_visible_copper_y;
	const sprites = MACHINE.sprites;
	sprites.onNewFrame(rasterY);
	let remainingLines = PAL_VIDEO_LINES_COUNT;
	let d = 4 * AMIGA_screenScaleX * (monitor_w * monitor_top_border_h + monitor_left_border_w);
	for (let y = 0; y < bitplanesStartY - first_visible_copper_y; y++, rasterY++, remainingLines--) {
		sprites.onNewLine(rasterY);
		for (let rasterX = copper_firstRasterX(rasterY); rasterX < SIMU_DEFAULT_WIDTH; rasterX++, copperExecMove--) {
			if (DMA_Copper && (copperExecMove <= 0)) {
				if (copper_processOneInstr(rasterX, rasterY))
					bitplanes_updateAllValues(); // in case the just executed copper instruction modified some HW register
			}
			if (rasterX < 0) continue;
			useColorIndex(0);	// write color00 outside of display window
			drawLowresPixel(BPL_R, BPL_G, BPL_B);
		}
		MACHINE.dma.endLine(rasterY);
		d += 4 * AMIGA_screenScaleX * (monitor_w - SIMU_DEFAULT_WIDTH);
	}

	// DRAW PLAYFIELDS
	let bplY = 0;
	for (;bplY < PLAYFIELD_LINES_COUNT; bplY++, rasterY++, remainingLines--) {
		let bplReadX = -1; // nothing read on this line
		let newPointers = 0; // bitplanes whose address is changed after this line is read: 1 bit each
		const firstRasterX = copper_firstRasterX(rasterY);
		for (let rasterX = firstRasterX; rasterX < SIMU_DEFAULT_WIDTH; rasterX++, copperExecMove--) {
			if (MACHINE.stop) return;
			if (DMA_Copper && (copperExecMove <= 0)) {
				if (copper_processOneInstr(rasterX, rasterY)) {
					bitplanes_updateAllValues(); // in case the just executed copper instruction modified some HW register
					const bpl = (copper_lastRegister - BPL1PTH) >> 2;
					if (copper_lastRegister && bpl >= 0 && bpl < 6) {
						if (rasterX < DisplayDataFetchLastPix) bplReadY[bpl] = 0; // from now on, reads at the new address
						else newPointers |= 1 << bpl;
					}
				}
			}
			// Sprite DMA: the copper has the time to do 5 MOVEs at the beginning of a line before the first sprite is read
			if (rasterX == -51 || (rasterX == 0 && firstRasterX == 0))
				sprites.onNewLine(rasterY);
			if (rasterX < 0) continue; // on the left of the image: only the copper and the sprite DMA work
			if (!DMA_Bitplane) { // no bitplane: only color00
				useColorIndex(0);
				drawLowresPixel(BPL_R, BPL_G, BPL_B);
				continue;
			}
			if (isHires && AMIGA_screenScaleX == 1) {
				const line = Math.floor(d / 4 / monitor_w), column = d / 4 - line * monitor_w;
				imgdata = bitplanes_widenPicture(data, monitor_w, monitor_h);
				data = imgdata.data;
				d = 4 * 2 * (line * monitor_w + column);
			}
			// only color00 on the left of the bitplanes, outside of the display window, and under it
			const isVisible = rasterX >= DisplayWindowStart_x && rasterX < DisplayWindowStop_x;
			if (rasterX < DisplayDataFetchFirstPix || rasterY >= DisplayWindowStop_y || (!isVisible && rasterX >= DisplayDataFetchLastPix)) {
				useColorIndex(0);
				drawLowresPixel(BPL_R, BPL_G, BPL_B);
				continue;
			}
			if (bplReadX < 0) {
				bplReadX = 0;
				useColorIndex(0); // HAM: colour before the first pixel
				// the pixels on the left of the screen, and the sprites that begin on the left of the bitplanes
				for (let i = rasterX - DisplayDataFetchFirstPix; i > 0; i--, bplReadX++) bitplanes_readPixel(bplReadX, bplReadY);
				if (!sprites.lineIsEmpty) for (let i = 16; i > 0; i--) sprites.getPixel(RASTER_FIRST_HPOS + rasterX - i);
			}
			const spriteColor = sprites.lineIsEmpty ? 0 : sprites.getPixel(RASTER_FIRST_HPOS + rasterX);
			const pixelsCount = isHires ? 2 : 1;
			for (let i = 0; i < pixelsCount; i++) {
				bitplanes_readPixel(bplReadX * pixelsCount + i, bplReadY);
				let r = BPL_R, g = BPL_G, b = BPL_B; // don't change BPL_R, G and B: HAM needs the colour of the previous pixel
				let color = -1;
				if (!isVisible) color = AMIGA_customregs[COLOR0 / 2];
				else if (spriteColor != 0 && bitpane_bplCount > 0 &&
					(isDualPlayfield ? sprites.isInFront(pf1Color != 0, pf2Color != 0) : sprites.isInFront(false, pf1Color != 0)))
					color = AMIGA_customregs[COLOR0 / 2 + spriteColor];
				if (color >= 0) {
					r = ((color >>> 8) & 15) * 16;
					g = ((color >>> 4) & 15) * 16;
					b = (color & 15) * 16;
				}
				if (isHires) drawPixel(r, g, b);
				else drawLowresPixel(r, g, b);
			}
			bplReadX++;
		}
		// only the bitplanes that are read go to the next line
		const readCount = !DMA_Bitplane ? 0 : isHires || bitpane_bplCount == 7 ? Math.min(4, bitpane_bplCount) : bitpane_bplCount;
		// the DMA writes what it reads in BPL5DAT and BPL6DAT: they hold the last word of the line, until the program writes them again
		for (let i = 4; i < readCount; i++) {
			const adrs = bitplaneAdrs[i] + bplReadY[i] + bplHorizByteCount - 2;
			if (!(newPointers & (1 << i))) AMIGA_customregs[(i == 4 ? BPL5DAT : BPL6DAT) / 2] = (MACHINE.ram[adrs] << 8) | MACHINE.ram[adrs + 1];
		}
		for (let i = 0; i < 6; i++) {
			if (newPointers & (1 << i)) bplReadY[i] = 0;
			else if (i < readCount) bplReadY[i] += bplHorizByteCount + bitplaneMod[i];
		}
		MACHINE.dma.endLine(rasterY);
		d += 4 * AMIGA_screenScaleX * (monitor_w - SIMU_DEFAULT_WIDTH);
	}
	
	// DRAW COLOR00 FOR THE BOTTOM BORDER (PLAYFIELD_LINES_COUNT to PAL_VIDEO_LINES_COUNT)
	for (; remainingLines>0; bplY++, rasterY++, remainingLines--) {
		sprites.onNewLine(rasterY);
		for (let rasterX = copper_firstRasterX(rasterY); rasterX < SIMU_DEFAULT_WIDTH; rasterX++, copperExecMove--) {
			if (DMA_Copper && (copperExecMove <= 0)) {
				if (copper_processOneInstr(rasterX, rasterY))
					bitplanes_updateAllValues(); // in case the just executed copper instruction modified some HW register
			}
			if (rasterX < 0) continue;
			useColorIndex(0);	// write color00 outside of display window
			drawLowresPixel(BPL_R, BPL_G, BPL_B);
		}
		MACHINE.dma.endLine(rasterY);
		d += 4 * AMIGA_screenScaleX * (monitor_w - SIMU_DEFAULT_WIDTH);
	}

	// update BPLxPT (should be done every 16 pix in theory, but no difference here as it's write only registers)
	for (let i = 0; i < 6; i++) {
		let bplAdrs = (bitplaneAdrs[i] + bplReadY[i] + bplHorizByteCount) & (~15);
		AMIGA_setCustom_L(BPL1PTH + 4 * i, bplAdrs);
	}

	BACKBUF_CTX.imageSmoothingEnabled = false;    
	BACKBUF_CTX.putImageData(imgdata,0,0);
}

function AMIGA_Chunky8_update() {
	BACKBUF_CTX.imageSmoothingEnabled = false;
	BACKBUF_CTX.imageSmoothingEnabled = false;
	let imgdata = BACKBUF_CTX.getImageData(0, 0, SIMU_DEFAULT_WIDTH, PAL_VIDEO_LINES_COUNT);
	let data = imgdata.data;

	const rptX = Math.floor(AMIGA_Chunky8.dw / AMIGA_Chunky8.sw);
	const rptY = Math.floor(AMIGA_Chunky8.dh / AMIGA_Chunky8.sh);
	let read = AMIGA_Chunky8.buf;
	for (let y = 0; y < AMIGA_Chunky8.sh; y++) {
		let d = SIMU_DEFAULT_WIDTH * 4 * y * rptY;
		for (let x = 0; x < AMIGA_Chunky8.sw; x++) {
			const color = MACHINE.getRAMValue(read, 1, false);
			if (MACHINE.stop) return;
			read++;
			const blue = color;
			const green = color;
			const red =color;
			for (let j = 0; j < rptY; j++) {
				const jOfs = j * SIMU_DEFAULT_WIDTH * 4;
				for (let i = 0; i < rptX; i++) {
					data[jOfs + d + 4 * i] = red;
					data[jOfs + d + 4 * i + 1] = green;
					data[jOfs + d + 4 * i + 2] = blue;
					data[jOfs + d + 4 * i + 3] = 255;	
				}
			}
			d += 4 * rptX; 
		}
		d += 4 * rptY;
	}

	BACKBUF_CTX.imageSmoothingEnabled = false;    
	BACKBUF_CTX.putImageData(imgdata,0,0);
}

