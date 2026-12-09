# Changelog

## 0.1.0
First release: an embeddable audio editor and simple DAW, built the same way as the video editor.
- **Timeline** of audio and MIDI tracks on a bar-and-beat ruler: move, trim, split, duplicate, ripple delete, fades, clip gain and pan, speed, snap to clips and a tempo grid, insert or replace, undo and redo.
- **Upload** sound files (decoded in the browser, waveforms drawn from them) and `.mid` files (become MIDI tracks).
- **Record** the microphone (with input choice, level meter, count-in and overdubbing) and MIDI: a MIDI keyboard through Web MIDI, the on-screen piano, or the computer's keys.
- **Piano roll** for MIDI clips: add, move, resize, delete, velocity, quantise, transpose. Built-in instruments (piano, electric piano, organ, pluck, bass, pad, lead, bell, drum kit); hosts can add their own.
- **Mix**: track volume, pan, mute, solo, five track effects (low cut, high cut, echo, reverb, compressor), master volume, metronome.
- **Export** the mix as WAV (16, 24 or 32 bit) and the MIDI tracks as a Standard MIDI File; download and/or store through the adapter.
- Core (framework-free), React component, `<audio-editor>` web component, adapter, options, labels, CSS variables and a JSON schema for the project data.
