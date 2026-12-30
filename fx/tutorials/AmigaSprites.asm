; Amiga hardware sprites:
; - sprite 0 is used 3 times down the screen (3 balls)
; - sprites 2 and 3 are attached: one image with 15 colours
; - the balls 1 and 3 are in front of the columns, the ball 2 is behind them (the copper changes BPLCON2)
; Sprites have to be in chip ram, and have an even address.

SPR_H       EQU 16
SCREEN_X    EQU $81         ; position of the first pixel of the bitplanes, in sprite coordinates
SCREEN_Y    EQU $2c

init:
    lea     CUSTOM,a6
    ; first column: 32 pixels wide at x = 96. Second one at x = 192
    lea     bitplane,a0
    move.w  #256-1,d0
.line
    move.l  #$ffffffff,12(a0)
    move.l  #$ffffffff,24(a0)
    lea     40(a0),a0
    dbf     d0,.line

    ; write the addresses in the copper list
    move.l  #bitplane,d0
    lea     cop_bpl,a0
    bsr     setPointer
    lea     cop_spr,a0
    move.l  #ball,d0
    bsr     setPointer      ; sprite 0
    move.l  #empty,d0
    bsr     setPointer
    move.l  #attached_even,d0
    bsr     setPointer      ; sprite 2
    move.l  #attached_odd,d0
    bsr     setPointer      ; sprite 3
    moveq   #4-1,d1
.empty
    move.l  #empty,d0
    bsr     setPointer      ; sprites 4 to 7
    dbf     d1,.empty

    move.l  #copperlist,COP1LCH(a6)
    move.w  #$83a0,DMACON(a6)   ; bitplane + copper + sprite DMA
    rts

; d0: address, a0: 2 MOVEs of the copper list. Moves a0 to the next pointer
setPointer:
    move.w  d0,6(a0)
    swap    d0
    move.w  d0,2(a0)
    addq.l  #8,a0
    rts

update:
    addq.w  #1,time
    ; the 3 balls move horizontally
    lea     ball,a0
    moveq   #0,d2           ; index of the ball
.ball
    move.w  time(pc),d0
    move.w  d2,d1
    mulu    #90,d1
    add.w   d1,d0
    bsr     triangle        ; d0 = 0 to 255
    add.w   #SCREEN_X+24,d0
    move.w  d2,d1
    mulu    #60,d1
    add.w   #SCREEN_Y+30,d1
    moveq   #0,d3
    bsr     setSprite
    lea     4+SPR_H*4(a0),a0
    addq.w  #1,d2
    cmp.w   #3,d2
    bne.s   .ball

    ; the attached sprite: same position for both
    move.w  time(pc),d0
    add.w   d0,d0
    bsr     triangle
    add.w   #SCREEN_X+24,d0
    move.w  #SCREEN_Y+210,d1
    moveq   #0,d3
    lea     attached_even,a0
    bsr     setSprite
    move.w  #$80,d3         ; attach bit: in the odd sprite
    lea     attached_odd,a0
    bsr     setSprite
    rts

; d0 = 0 to 255, then 255 to 0...
triangle:
    and.w   #511,d0
    cmp.w   #256,d0
    blt.s   .up
    neg.w   d0
    add.w   #511,d0
.up
    rts

; writes the 2 control words of a sprite
; a0: sprite, d0: x, d1: y, d3: $80 to attach it. d4 and d5 are modified
setSprite:
    move.w  d1,d4           ; VSTART
    move.w  d1,d5
    add.w   #SPR_H,d5       ; VSTOP
    move.w  d0,-(sp)
    lsr.w   #1,d0
    move.b  d4,(a0)         ; VSTART, bits 0 to 7
    move.b  d0,1(a0)        ; HSTART, bits 1 to 8
    move.b  d5,2(a0)        ; VSTOP, bits 0 to 7
    move.w  (sp)+,d0
    move.w  d0,-(sp)
    and.w   #1,d0           ; HSTART, bit 0
    or.w    d3,d0
    btst    #8,d4
    beq.s   .noStart8
    or.w    #4,d0           ; VSTART, bit 8
.noStart8
    btst    #8,d5
    beq.s   .noStop8
    or.w    #2,d0           ; VSTOP, bit 8
.noStop8
    move.b  d0,3(a0)
    move.w  (sp)+,d0
    rts

time: dc.w 0

    section sprites,data_c

copperlist:
    dc.w    DIWSTRT,$2c81,DIWSTOP,$2cc1,DDFSTRT,$0038,DDFSTOP,$00d0
    dc.w    BPLCON0,$1200,BPLCON1,0,BPL1MOD,0,BPL2MOD,0
cop_bpl:
    dc.w    BPL1PTH,0,BPL1PTL,0
cop_spr:
    dc.w    SPR0PTH,0,SPR0PTL,0,SPR1PTH,0,SPR1PTL,0
    dc.w    SPR2PTH,0,SPR2PTL,0,SPR3PTH,0,SPR3PTL,0
    dc.w    SPR4PTH,0,SPR4PTL,0,SPR5PTH,0,SPR5PTL,0
    dc.w    SPR6PTH,0,SPR6PTL,0,SPR7PTH,0,SPR7PTL,0
    dc.w    COLOR0,$0112,COLOR1,$0456
    ; sprites 0 and 1: colours 17 to 19. They are also used by attached sprites
    dc.w    $1a2,$0720,$1a4,$0e60,$1a6,$0fff
    dc.w    $1a8,$0830,$1aa,$0940,$1ac,$0a50,$1ae,$0b60
    dc.w    $1b0,$0b70,$1b2,$0b81,$1b4,$0b93,$1b6,$0ba5
    dc.w    $1b8,$0ab7,$1ba,$09b9,$1bc,$07bb,$1be,$05bd
    ; 1st and 3rd balls: in front of the columns. 2nd one: behind them
    dc.w    BPLCON2,$0024
    dc.w    $7c01,$fffe
    dc.w    BPLCON2,$0000
    dc.w    $a401,$fffe
    dc.w    BPLCON2,$0024
    dc.w    $ffff,$fffe

; one sprite: 2 control words, then 2 words for each line, then 2 control words for the next use. 0,0 to finish
ball:
    REPT 3
    dc.w    0,0             ; filled by setSprite
    dc.w    $07e0,$0000
    dc.w    $1ff8,$0000
    dc.w    $3c3c,$03c0
    dc.w    $7e0e,$0ff0
    dc.w    $7f06,$1ff8
    dc.w    $ff07,$1ff8
    dc.w    $df03,$3ffc
    dc.w    $ce03,$3ffc
    dc.w    $c003,$3ffc
    dc.w    $c003,$3ffc
    dc.w    $e007,$1ff8
    dc.w    $6006,$1ff8
    dc.w    $700e,$0ff0
    dc.w    $3c3c,$03c0
    dc.w    $1ff8,$0000
    dc.w    $07e0,$0000
    ENDR
    dc.w    0,0

attached_even:              ; bits 0 and 1 of the colours
    dc.w    0,0
    dc.w    $04c0,$0420
    dc.w    $1998,$1878
    dc.w    $3330,$30f0
    dc.w    $6666,$61e0
    dc.w    $4ccc,$43c2
    dc.w    $9999,$8787
    dc.w    $3333,$0f0f
    dc.w    $6666,$1e1e
    dc.w    $cccc,$3c3c
    dc.w    $9999,$7878
    dc.w    $3333,$f0f0
    dc.w    $6666,$61e0
    dc.w    $4ccc,$43c2
    dc.w    $1998,$0784
    dc.w    $1330,$0f08
    dc.w    $0660,$0600
    dc.w    0,0

attached_odd:               ; bits 2 and 3 of the colours
    dc.w    0,0
    dc.w    $03e0,$0000
    dc.w    $07f8,$0000
    dc.w    $0ff0,$000c
    dc.w    $1fe0,$001e
    dc.w    $3fc0,$003e
    dc.w    $7f80,$007f
    dc.w    $ff00,$00ff
    dc.w    $fe01,$01ff
    dc.w    $fc03,$03ff
    dc.w    $f807,$07ff
    dc.w    $f00f,$0fff
    dc.w    $601e,$1ffe
    dc.w    $403e,$3ffe
    dc.w    $007c,$3ffc
    dc.w    $00f8,$1ff8
    dc.w    $01e0,$07e0
    dc.w    0,0

empty:
    dc.w    0,0

bitplane:
    ds.b    40*256
