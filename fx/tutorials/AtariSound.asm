; Atari sound: a small music player for the 3 channels of the YM2149, and a drum played by the DMA of the STE.
; - the player is called by the VBL interrupt, 50 times per second
; - to write in a register of the YM2149: its number in $ffff8800, then the value in $ffff8802
; - on a ST, everything works but the drum: the DMA sound only exists on the STE
; The entry of this FX in user_fx.js has hasAudio : true

SPEED       EQU 6           ; frames per row
DRUM_LEN    EQU 2048
YM          EQU $ffff8800

init:
    ; the drum: noise that fades out
    lea     drum,a0
    move.l  #$1234567,d0
    move.w  #DRUM_LEN,d1
.noise
    move.l  d0,d2
    lsl.l   #5,d2
    eor.l   d2,d0
    move.l  d0,d2
    moveq   #11,d3
    lsr.l   d3,d2
    eor.l   d2,d0
    move.b  d0,d2
    ext.w   d2
    muls    d1,d2
    moveq   #12,d3
    asr.l   d3,d2           ; d1 / DRUM_LEN / 2
    move.b  d2,(a0)+
    subq.w  #1,d1
    bne.s   .noise

    ; the picture: 4 columns of 64 pixels, with the colours 1, 2, 4 and 8
    move.l  #screen+255,d0
    and.l   #$ffffff00,d0   ; multiple of 256, for the ST
    move.l  d0,a0
    lsr.w   #8,d0
    move.b  d0,$ffff8203.w
    swap    d0
    move.b  d0,$ffff8201.w
    move.w  #200-1,d7
.line
    lea     8(a0),a1
    moveq   #4-1,d6         ; columns
.column
    moveq   #3,d1
    sub.w   d6,d1
    add.w   d1,d1           ; bitplane of the column
    moveq   #4-1,d5         ; 4 x 16 pixels
.block
    move.w  #$ffff,(a1,d1.w)
    addq.l  #8,a1
    dbf     d5,.block
    addq.l  #8,a1
    dbf     d6,.column
    lea     160(a0),a0
    dbf     d7,.line
    clr.w   $ffff8240.w

    ; the sound chip: square waves on the 3 channels, no noise
    lea     YM.w,a0
    move.b  #7,(a0)
    move.b  #%00111000,2(a0)

    move.w  #SPEED-1,tick
    move.l  #song,position
    move.w  #$2700,sr
    move.l  #vbl,$70.w      ; M68KWB_NOERROR
    move.w  #$2300,sr
    rts

update:                     ; the main program has nothing to do
    rts

vbl:
    movem.l d0-d7/a0-a6,-(sp)
    addq.w  #1,tick
    cmp.w   #SPEED,tick
    bne.s   .volumes
    clr.w   tick
    bsr     playRow
.volumes
    ; each sound fades out
    lea     YM.w,a6
    lea     volumes,a0
    lea     fades,a1
    lea     $ffff8240.w,a2
    moveq   #2,d6           ; offset of the colour: 1, 2, 4, 8
    moveq   #0,d7
.channel
    move.w  (a0),d0
    lsr.w   #4,d0           ; 0..255 becomes 0..15
    cmp.w   #3,d7
    beq.s   .drum           ; the volume of the drum is in its samples
    move.w  d7,d1
    addq.w  #8,d1
    move.b  d1,(a6)         ; registers 8, 9 and 10
    move.b  d0,2(a6)
.drum
    lsr.w   #1,d0
    move.w  d0,d1
    lsl.w   #4,d1
    or.w    d1,d0
    move.w  d0,(a2,d6.w)
    add.w   d6,d6
    move.w  (a0),d0
    sub.w   (a1)+,d0
    bpl.s   .positive
    moveq   #0,d0
.positive
    move.w  d0,(a0)+
    addq.w  #1,d7
    cmp.w   #4,d7
    bne.s   .channel
    movem.l (sp)+,d0-d7/a0-a6
    rte

playRow:
    lea     YM.w,a6
    move.l  position,a0
    lea     periods,a1
    lea     volumes,a4
    lea     startVolumes,a5
    moveq   #0,d7           ; register: 0, 2, 4
.note
    moveq   #0,d0
    move.b  (a0)+,d0
    beq.s   .next
    subq.w  #1,d0
    add.w   d0,d0
    move.b  d7,(a6)         ; low byte of the period
    move.b  1(a1,d0.w),2(a6)
    addq.w  #1,d7
    move.b  d7,(a6)         ; high byte
    move.b  (a1,d0.w),2(a6)
    subq.w  #1,d7
    move.w  (a5),(a4)
.next
    addq.l  #2,a4
    addq.l  #2,a5
    addq.w  #2,d7
    cmp.w   #6,d7
    bne.s   .note

    tst.b   (a0)+
    beq.s   .noDrum
    move.w  (a5),(a4)
    IFD TARGET_STE
    clr.b   $ffff8901.w     ; stop
    move.l  #drum,d0
    lea     $ffff8903.w,a2
    bsr.s   setAddress
    add.l   #DRUM_LEN,d0
    lea     $ffff890f.w,a2
    bsr.s   setAddress
    move.b  #%10000001,$ffff8921.w  ; mono, 12517 Hz
    move.b  #1,$ffff8901.w  ; play once
    ENDC
.noDrum
    cmp.l   #song_end,a0
    bne.s   .notEnd
    lea     song,a0
.notEnd
    move.l  a0,position
    rts

; Writes the address d0 in 3 registers: high, middle, low
setAddress:
    move.l  d0,d1
    swap    d1
    move.b  d1,(a2)
    move.l  d0,d1
    lsr.w   #8,d1
    move.b  d1,2(a2)
    move.b  d0,4(a2)
    rts

    section data

tick:       dc.w 0
position:   dc.l 0
volumes:    dc.w 0,0,0,0
startVolumes: dc.w 240,224,192,240
fades:      dc.w 6,3,6,24

; 4 octaves: 125000 / frequency
periods:
    dc.w    1911,1804,1703,1607,1517,1432,1351,1276,1204,1136,1073,1012
    dc.w    956,902,851,804,758,716,676,638,602,568,536,506
    dc.w    478,451,426,402,379,358,338,319,301,284,268,253
    dc.w    239,225,213,201,190,179,169,159,150,142,134,127

; One line per row: bass, melody, arpeggio (0: nothing, 1: C of the lowest octave, 2: C#...), drum (0 or 1)
song:
    dc.b    10,37,34,0      ; A minor
    dc.b    0,0,29,0
    dc.b    10,0,25,1
    dc.b    0,36,29,0
    dc.b    10,37,34,0
    dc.b    0,0,29,0
    dc.b    10,41,25,1
    dc.b    0,0,29,0
    dc.b    6,42,30,0      ; F
    dc.b    0,0,25,0
    dc.b    6,41,22,1
    dc.b    0,0,25,0
    dc.b    6,37,30,0
    dc.b    0,0,25,0
    dc.b    6,0,22,1
    dc.b    0,0,25,0
    dc.b    1,41,32,0      ; C
    dc.b    0,0,29,0
    dc.b    1,0,25,1
    dc.b    0,44,29,0
    dc.b    1,41,32,0
    dc.b    0,0,29,0
    dc.b    1,37,25,1
    dc.b    0,0,29,0
    dc.b    8,39,32,0      ; G
    dc.b    0,0,27,0
    dc.b    8,0,24,1
    dc.b    0,0,27,0
    dc.b    8,36,32,0
    dc.b    0,0,27,0
    dc.b    8,39,24,1
    dc.b    0,0,27,0
song_end:

    even
drum:
    ds.b    DRUM_LEN
screen:
    ds.b    32000+256
