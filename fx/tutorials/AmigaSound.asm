; Amiga sound: a small music player for the 4 channels of Paula.
; - it is called once per frame. A player called by the VBL interrupt does the same
; - the bass, the melody and the arpeggio loop on a waveform of 32 bytes. The drum is played once
; - to start a sound, its channel has to be stopped, and the program must WAIT before it switches the channel on again:
;   Paula first finishes the 2 bytes that it was playing. Without this wait, the previous sound goes on, here as on the real Amiga
; The entry of this FX in user_fx.js has hasAudio : true
; Samples have to be in chip ram, and have an even address.

SPEED       EQU 6           ; frames per row
WAVE_LEN    EQU 32
DRUM_LEN    EQU 2048

init:
    lea     CUSTOM,a6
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
    moveq   #11,d3
    asr.l   d3,d2           ; d1 / DRUM_LEN
    move.b  d2,(a0)+
    subq.w  #1,d1
    bne.s   .noise

    move.l  #copperlist,COP1LCH(a6)
    move.w  #$8380,DMACON(a6)   ; copper and bitplane DMA
    move.w  #SPEED-1,tick
    move.l  #song,position
    rts

update:
    lea     CUSTOM,a6
    addq.w  #1,tick
    cmp.w   #SPEED,tick
    bne.s   .volumes
    clr.w   tick
    bsr     playRow
.volumes
    ; each sound fades out
    lea     volumes,a0
    lea     fades,a1
    lea     AUD0VOL(a6),a2
    lea     bar1+2,a3
    moveq   #4-1,d7
.channel
    move.w  (a0),d0
    move.w  d0,(a2)
    move.w  d0,d1           ; colour of the bar: 0..64 becomes $000..$0f8
    lsr.w   #2,d1
    cmp.w   #15,d1
    ble.s   .colour
    moveq   #15,d1
.colour
    move.w  d1,d2
    lsl.w   #4,d1
    lsr.w   #1,d2
    or.w    d2,d1
    move.w  d1,(a3)
    sub.w   (a1)+,d0
    bpl.s   .positive
    moveq   #0,d0
.positive
    move.w  d0,(a0)+
    lea     16(a2),a2
    lea     bar2-bar1(a3),a3
    dbf     d7,.channel
    rts

playRow:
    move.l  position,a0
    moveq   #0,d6           ; channels to start
    moveq   #0,d5
    lea     AUD0LCH(a6),a2
    lea     periods,a1
    lea     samples,a3
    lea     volumes,a4
    lea     startVolumes,a5
    ; which channels have a new note?
    moveq   #4-1,d7
.find
    tst.b   (a0,d5.w)
    beq.s   .none
    bset    d5,d6
.none
    addq.w  #1,d5
    dbf     d7,.find
    move.w  d6,DMACON(a6)   ; stop them

    moveq   #4-1,d7
.note
    moveq   #0,d0
    move.b  (a0)+,d0
    beq.s   .next
    move.l  (a3),(a2)       ; address
    move.w  4(a3),4(a2)     ; length in words
    move.w  6(a3),d1        ; the drum has a fixed period
    bne.s   .period
    subq.w  #1,d0
    add.w   d0,d0
    move.w  (a1,d0.w),d1
.period
    move.w  d1,6(a2)
    move.w  (a5),(a4)
.next
    addq.l  #8,a3
    addq.l  #2,a4
    addq.l  #2,a5
    lea     16(a2),a2
    dbf     d7,.note

    cmp.l   #song_end,a0
    bne.s   .notEnd
    lea     song,a0
.notEnd
    move.l  a0,position

    moveq   #16,d1          ; 2 bytes at the longest period (1712) last 15 lines
    bsr.s   waitLines
    or.w    #$8200,d6
    move.w  d6,DMACON(a6)   ; start
    moveq   #2,d1
    bsr.s   waitLines
    ; The channel has read its address and its length. The next ones are used at the end of the sample: silence after the drum
    move.l  #silence,AUD3LCH(a6)
    move.w  #1,AUD3LEN(a6)
    rts

; Waits for d1 raster lines
waitLines:
    move.b  VHPOSR(a6),d0
.same
    cmp.b   VHPOSR(a6),d0
    beq.s   .same
    subq.w  #1,d1
    bne.s   waitLines
    rts

    section data

tick:       dc.w 0
position:   dc.l 0
volumes:    dc.w 0,0,0,0
startVolumes: dc.w 64,48,28,40
fades:      dc.w 3,1,2,4

; address, length in words, period (0: the one of the note)
samples:
    dc.l    wave_bass
    dc.w    WAVE_LEN/2,0
    dc.l    wave_lead
    dc.w    WAVE_LEN/2,0
    dc.l    wave_lead
    dc.w    WAVE_LEN/2,0
    dc.l    drum
    dc.w    DRUM_LEN/2,220

; 4 octaves, for a waveform of 32 bytes: 3546895 / 32 / frequency
periods:
    dc.w    1712,1616,1525,1440,1357,1281,1209,1141,1077,1017,961,907
    dc.w    856,808,762,720,678,640,604,570,538,508,480,453
    dc.w    428,404,381,360,339,320,302,285,269,254,240,226
    dc.w    214,202,190,180,170,160,151,143,135,127,120,113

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
; triangle
wave_bass:
    dc.b    0,15,31,47,63,79,95,111,127,111,95,79,63,47,31,15
    dc.b    0,-15,-31,-47,-63,-79,-95,-111,-127,-111,-95,-79,-63,-47,-31,-15
; narrow pulse
wave_lead:
    dc.b    90,90,90,90,90,90,90,90,-30,-30,-30,-30,-30,-30,-30,-30
    dc.b    -30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30
silence:
    dc.w    0
drum:
    ds.b    DRUM_LEN

copperlist:
    dc.w    DIWSTRT,$2c81,DIWSTOP,$2cc1,DDFSTRT,$0038,DDFSTOP,$00d0
    dc.w    BPLCON0,$0200       ; no bitplane
    dc.w    COLOR0,$000
    dc.w    $5001,$fffe
bar1:
    dc.w    COLOR0,$000
    dc.w    $6801,$fffe,COLOR0,$000,$7001,$fffe
bar2:
    dc.w    COLOR0,$000
    dc.w    $8801,$fffe,COLOR0,$000,$9001,$fffe
bar3:
    dc.w    COLOR0,$000
    dc.w    $a801,$fffe,COLOR0,$000,$b001,$fffe
bar4:
    dc.w    COLOR0,$000
    dc.w    $c801,$fffe,COLOR0,$000
    dc.l    $fffffffe
