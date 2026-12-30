; Amiga display modes:
; - top: extra half-brite, 6 bitplanes. Colours 32 to 63 are colours 0 to 31 with half of the intensity
; - middle: high resolution, 640 pixels, 1 bitplane
; - bottom: HAM with 7 bitplanes, a mode of the OCS chipset. Only 4 bitplanes are in memory, BPL5DAT and BPL6DAT replace the 2 others
; - DDFSTRT reads 16 low resolution pixels (32 in high resolution) more than what is displayed: BPLCON1 scrolls the middle part
;   smoothly, and the display window hides the pixels that come in on the left
; Bitplanes have to be in chip ram.

; Screen, from top to bottom (the display starts at line $2c = 44 of the video frame):
;   lines  44 to 143: extra half-brite part, EHB_H lines
;   lines 144 to 163: 20 empty lines, the copper prepares the second part there
;   lines 164 to 243: high resolution part, HIRES_H lines
;   lines 244 to 255: 12 empty lines, the copper prepares the third part there
;   lines 256 to 299: HAM part, HAM_H lines

EHB_H       EQU 100         ; height of the extra half-brite part, in lines
HIRES_H     EQU 80          ; height of the high resolution part, in lines
HIRES_BYTES EQU 84          ; 640 pixels + 32 read on the left
HAM_H       EQU 44          ; height of the HAM part, in lines
HAM_LINE    EQU $2c+EHB_H+20+HIRES_H+12 ; first line of the HAM part: 256. The copper list needs it to be 256 or more

init:
    lea     CUSTOM,a6
    ; 32 columns of 10 pixels. The colour changes in the middle: n, then n+32
    lea     ehb,a0
    ; bitplane d7 holds bit d7 of the colour number: a pixel is set when this bit is set in its column number
    moveq   #0,d7               ; bitplane
.plane
    moveq   #0,d0               ; x
.x
    move.w  d0,d1
    ext.l   d1
    divu.w  #10,d1              ; column
    btst    d7,d1               ; is bit d7 of the colour number set?
    beq.s   .next
    move.w  d0,d2
    lsr.w   #3,d2               ; byte of the line that holds the pixel: x / 8
    moveq   #7,d3               ; bit in this byte: 7 - (x and 7), the leftmost pixel is bit 7
    sub.w   d0,d3               ; BSET only uses bits 0 to 2 of the bit number
    bset    d3,0(a0,d2.w)
.next
    addq.w  #1,d0
    cmp.w   #320,d0             ; 320 pixels = 40 bytes per line
    bne.s   .x
    ; copy the first line to the other ones
    lea     40(a0),a1
    move.w  #40*(EHB_H-1)-1,d0  ; DBF loops d0 + 1 times
.copy
    move.b  (a0)+,(a1)+
    dbf     d0,.copy
    lea     40(a0),a0           ; a0 was on the last line: go to the next bitplane
    addq.w  #1,d7
    cmp.w   #5,d7               ; 5 bitplanes for colours 0 to 31
    bne.s   .plane
    ; The 6th bitplane adds 32 to the colour number, which is what selects the half intensity
    ; 6th bitplane: lower half
    lea     40*EHB_H/2(a0),a0   ; skip the upper half, it stays at 0
    move.w  #40*EHB_H/4/2-1,d0  ; half of a bitplane, in long words
.half
    move.l  #$ffffffff,(a0)+
    dbf     d0,.half

    ; high resolution: vertical lines of 1 pixel, further and further apart, then a diagonal
    lea     hires,a0
    moveq   #0,d6               ; y
.line
    moveq   #0,d0               ; x
    moveq   #1,d5               ; distance to the next line
.dot
    bsr.s   plot
    add.w   d5,d0               ; x = 0, 1, 3, 6, 10, 15...
    addq.w  #1,d5
    cmp.w   #HIRES_BYTES*8,d0
    blo.s   .dot
    ; diagonal: 6 pixels to the right on each line
    move.w  d6,d0
    mulu.w  #6,d0
    bsr.s   plot
    lea     HIRES_BYTES(a0),a0
    addq.w  #1,d6
    cmp.w   #HIRES_H,d6
    bne.s   .line

    bsr     drawHam

    ; addresses in the copper list
    move.l  #ehb,d0
    lea     cop_ehb,a0
    moveq   #6-1,d1             ; 6 bitplanes
.pointer
    bsr.s   setPointer
    add.l   #40*EHB_H,d0        ; the bitplanes follow each other in memory
    dbf     d1,.pointer
    move.l  #hires,d0
    lea     cop_hires,a0
    bsr.s   setPointer
    move.l  #ham,d0
    lea     cop_ham,a0
    moveq   #4-1,d1             ; 4 bitplanes only, there is no address for bitplanes 5 and 6
.hamPointer
    bsr.s   setPointer
    add.l   #40*HAM_H,d0
    dbf     d1,.hamPointer

    move.l  #copperlist,COP1LCH(a6)
    ; $8380 = $8000 (set the bits below) + $0200 (DMA master switch) + $0100 (bitplanes) + $0080 (copper)
    move.w  #$8380,DMACON(a6)   ; bitplane + copper DMA
    rts

; d0: x, a0: line
; byte: x / 8, bit: 7 - (x and 7). NOT gives the same 3 low bits as 7 - x, and BSET ignores the other ones
plot:
    move.w  d0,d2
    lsr.w   #3,d2
    move.w  d0,d3
    not.w   d3
    bset    d3,0(a0,d2.w)
    rts

; d0: address, a0: 2 MOVEs of the copper list. Moves a0 to the next pointer
; The 2 MOVEs are: dc.w BPLxPTH,high word,BPLxPTL,low word
; Offsets:              0       2         4       6
setPointer:
    move.w  d0,6(a0)            ; low word, in the MOVE to BPLxPTL
    swap    d0                  ; high word
    move.w  d0,2(a0)            ; in the MOVE to BPLxPTH
    swap    d0                  ; d0 as it was
    addq.l  #8,a0               ; 2 MOVEs = 8 bytes
    rts

; HAM (hold and modify): each pixel keeps the colour of the pixel on its left, and changes one component of it, red, green or blue.
; The 4 bitplanes hold the new value of this component. Bitplanes 5 and 6 choose the component, see the copper list:
; here it is always red, green, blue, blue. So 4 pixels make a point that can have any of the 4096 colours: 80 points per line.
; The colour of a point is exact from its third pixel on: the first two still hold components of the point on the left
; In this picture, red goes from 0 to 15 from left to right, blue from 15 to 0, and green from 0 to 15 from top to bottom
drawHam:
    lea     ham,a0              ; first line of the bitplane
    moveq   #0,d7               ; bitplane
.plane
    ; first line: green is 0, only red and blue are written
    moveq   #0,d6               ; x
.x
    moveq   #0,d1
    move.w  d6,d1
    divu.w  #20,d1              ; red: 16 columns of 20 pixels = 5 points
    move.w  d6,d0
    and.w   #3,d0               ; pixel in the point. 0: red, 1: green, 2 and 3: blue
    beq.s   .component
    subq.w  #1,d0
    beq.s   .next
    not.w   d1                  ; blue: NOT gives 15 - red in bits 0 to 3, the only ones used
.component
    btst    d7,d1               ; is bit d7 of the component set?
    beq.s   .next
    move.w  d6,d0
    bsr.s   plot
.next
    addq.w  #1,d6
    cmp.w   #320,d6
    bne.s   .x
    ; other lines: copy of the first one, with the green pixels added
    lea     40(a0),a1
    moveq   #1,d6               ; y
.line
    moveq   #0,d1
    move.w  d6,d1
    lsl.w   #4,d1
    divu.w  #HAM_H,d1           ; green: y * 16 / HAM_H
    moveq   #0,d2
    btst    d7,d1
    beq.s   .noGreen
    move.l  #$44444444,d2       ; %0100 for each point: its second pixel is the green one
.noGreen
    move.l  a0,a2
    moveq   #40/4-1,d0          ; 40 bytes, in long words
.copy
    move.l  (a2)+,d3
    or.l    d2,d3
    move.l  d3,(a1)+
    dbf     d0,.copy
    addq.w  #1,d6
    cmp.w   #HAM_H,d6
    bne.s   .line
    move.l  a1,a0               ; next bitplane
    addq.w  #1,d7
    cmp.w   #4,d7
    bne.s   .plane
    rts

update:
    ; scrolling: in high resolution, BPLCON1 goes from 0 to 7, by steps of 2 pixels
    addq.w  #1,time
    move.w  time(pc),d0
    lsr.w   #3,d0               ; one step every 8 frames
    and.w   #7,d0               ; 8 steps, then back to 0
    mulu.w  #$11,d0             ; same value in both halves: $11 scrolls odd bitplanes (bits 0-3) and even ones (bits 4-7)
    move.w  d0,cop_scroll+2     ; +2: the value, after the register number
    rts

time: dc.w 0

    section modes,data_c

; ---------------------------------------------------------------------------------------------------------------------
; Copper list. The copper runs it again from the start at each frame. Each instruction is 2 words:
; - MOVE: register offset from $dff000, value to write
; - WAIT: $VVHH with bit 0 set, $fffe
;     VV: line to wait for. HH: horizontal position, here always 0 (+ 1, the bit that means WAIT): the start of the line
;     $fffe: mask, all the bits of the position are compared
;   $2c01 is the first line of the display, and $2c01+(n<<8) is n lines lower.
;   VV has only 8 bits: to go beyond line 255, wait for the end of line 255 first, with $ffdf. Then VV is the line - 256.
;
; BPLCON0, bitplane control. The values used here are sums of:
;   $8000 high resolution
;   $7000 7 bitplanes    \
;   $6000 6 bitplanes     | bits 12 to 14 hold the number of bitplanes
;   $1000 1 bitplane     /
;   $0800 HAM
;   $0200 colour output, always set
; 6 bitplanes without HAM ($0800) nor dual playfield ($0400): this is what makes extra half-brite.
; ---------------------------------------------------------------------------------------------------------------------
copperlist:
    ; Display window: what is visible, for the three parts. $VVHH, in lines and low resolution pixels
    ;   DIWSTRT $2c81: starts at line $2c = 44, pixel $81 = 129
    ;   DIWSTOP $2cc1: stops at line $12c = 300, pixel $1c1 = 449. The hardware adds the $100 to both. Size: 320 x 256
    ; Data fetch: when the bitplanes are read on each line
    ;   $0038 to $00d0: standard values for 320 pixels, 1 word every 8 colour clocks: ($d0-$38)/8+1 = 20 words = 40 bytes
    dc.w    DIWSTRT,$2c81,DIWSTOP,$2cc1,DDFSTRT,$0038,DDFSTOP,$00d0
    ; BPLCON0 $0200: no bitplane for now
    ; BPLCON1 0: no scrolling. BPLCON2 0: default priorities, there is no sprite here
    ; BPL1MOD, BPL2MOD 0: bytes to skip at the end of each line (odd, then even bitplanes). The lines follow each other in memory
    dc.w    BPLCON0,$0200,BPLCON1,0,BPLCON2,0,BPL1MOD,0,BPL2MOD,0
    ; Address of the 6 bitplanes: high word, low word. init writes them in place of the zeros.
    ; They are set again at each frame, because the display moves these pointers while it reads the bitplanes
cop_ehb:
    dc.w    BPL1PTH,0,BPL1PTL,0,BPL2PTH,0,BPL2PTL,0,BPL3PTH,0,BPL3PTL,0
    dc.w    BPL4PTH,0,BPL4PTL,0,BPL5PTH,0,BPL5PTL,0,BPL6PTH,0,BPL6PTL,0
    ; Colours 0 to 31: colour n is register $180+2*n, its value is $RGB, from 0 to $f for each component.
    ; There is no register for colours 32 to 63: the hardware halves the components of colours 0 to 31 ($f60 gives $730)
    ; 0: black (background), 1: red, 2 to 6: orange, 7: yellow
    dc.w    $180,$000,$182,$f00,$184,$f30,$186,$f60,$188,$f90,$18a,$fb0,$18c,$fd0,$18e,$ff0
    ; 8 to 11: yellow to green, 12: green, 13 to 15: green to cyan
    dc.w    $190,$df0,$192,$bf0,$194,$8f0,$196,$4f0,$198,$0f0,$19a,$0f4,$19c,$0f8,$19e,$0fb
    ; 16: cyan, 17 to 20: cyan to blue, 21: blue, 22 and 23: purple
    dc.w    $1a0,$0ff,$1a2,$0df,$1a4,$0bf,$1a6,$08f,$1a8,$04f,$1aa,$00f,$1ac,$40f,$1ae,$80f
    ; 24 and 25: purple to magenta, 26: magenta, 27: pink, 28: white, 29 to 31: greys
    dc.w    $1b0,$b0f,$1b2,$d0f,$1b4,$f0f,$1b6,$f0a,$1b8,$fff,$1ba,$ccc,$1bc,$999,$1be,$666

    ; Line 44, first line of the display: 6 bitplanes, extra half-brite
    dc.w    $2c01,$fffe,BPLCON0,$6200
    ; EHB_H lines lower (line 144): bitplanes off. Only colour 0 is displayed until the next part
    dc.w    $2c01+(EHB_H<<8),$fffe
    dc.w    BPLCON0,$0200

    ; Data fetch for high resolution: 2 words every 8 colour clocks. $003c to $00d4 are the standard values for 640 pixels:
    ; (($d4-$3c)/8+1)*2 = 40 words
    ; Starting at $0034 reads 2 more words on the left: (($d4-$34)/8+1)*2 = 42 words = 84 bytes = HIRES_BYTES
    ; These 32 pixels are left of the display window: they come in when BPLCON1 moves the picture to the right
    dc.w    DDFSTRT,$0034,DDFSTOP,$00d4
    ; Address of the only bitplane, written by init
cop_hires:
    dc.w    BPL1PTH,0,BPL1PTL,0
    ; Scrolling: update writes the value, $00 to $77. 1 unit = 1 low resolution pixel = 2 high resolution pixels
cop_scroll:
    dc.w    BPLCON1,0
    ; New colours, from here to the bottom of the screen. Colour 0: dark blue, colour 1: white
    dc.w    $180,$012,$182,$fff
    ; 20 lines lower (line 164): high resolution, 1 bitplane
    dc.w    $2c01+((EHB_H+20)<<8),$fffe,BPLCON0,$9200
    ; HIRES_H lines lower (line 244): bitplanes off
    dc.w    $2c01+((EHB_H+20+HIRES_H)<<8),$fffe,BPLCON0,$0200

    ; HAM with 7 bitplanes: back to the values of low resolution, 320 pixels = 40 bytes, without scrolling
    dc.w    DDFSTRT,$0038,DDFSTOP,$00d0,BPLCON1,0
    ; Address of the 4 bitplanes that are in memory, written by init
cop_ham:
    dc.w    BPL1PTH,0,BPL1PTL,0,BPL2PTH,0,BPL2PTL,0,BPL3PTH,0,BPL3PTL,0,BPL4PTH,0,BPL4PTL,0
    ; BPLxDAT are the registers where the DMA writes the 16 pixels it has just read, before they are displayed.
    ; With 7 bitplanes, the DMA reads bitplanes 1 to 4 only, but 6 are displayed: what is written here in BPL5DAT and BPL6DAT
    ; stays there, and is repeated every 16 pixels. The memory and the DMA time of 2 bitplanes are saved.
    ; Bitplanes 6 and 5 give the meaning of the 4 other ones, for each pixel:
    ;   00: colour 0 to 15 of the palette, 01: new blue, 10: new red, 11: new green
    ;   BPL6DAT $cccc = 1100 1100 1100 1100
    ;   BPL5DAT $7777 = 0111 0111 0111 0111
    ;                   RGBB RGBB RGBB RGBB
    ; They have to be written after the extra half-brite part: with 6 bitplanes, the DMA replaces them on each line
    dc.w    BPL5DAT,$7777,BPL6DAT,$cccc
    ; $ffdf: end of line 255. Then the line numbers start again from 0
    dc.w    $ffdf,$fffe
    ; Line HAM_LINE = 256: 7 bitplanes ($7000) + HAM ($0800) + colour output ($0200)
    dc.w    ((HAM_LINE-256)<<8)+1,$fffe,BPLCON0,$7a00
    ; HAM_H lines lower (line 300, the end of the display window): bitplanes off
    dc.w    ((HAM_LINE+HAM_H-256)<<8)+1,$fffe,BPLCON0,$0200
    ; End of the list: waits for a position that does not exist, so the copper stops until the next frame
    dc.w    $ffff,$fffe

    section screens,bss_c
ehb:    ds.b 40*EHB_H*6         ; 6 bitplanes of 320 x EHB_H pixels, one after the other
hires:  ds.b HIRES_BYTES*HIRES_H ; 1 bitplane
ham:    ds.b 40*HAM_H*4         ; 4 bitplanes of 320 x HAM_H pixels, one after the other
