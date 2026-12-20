import { useEffect, useRef, useState } from "react";
import type { Caption } from "../../auto-editor/subtitles";

export default function AutoPreview({
  video,
  narration,
  captions,
  onSeek,
  seekRequest,
}: {
  video: File;
  narration: File;
  captions: Caption[];
  onSeek?: (time: number) => void;
  seekRequest?: { time: number; id: number };
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const frameRef = useRef(0);
  const onSeekRef = useRef(onSeek);
  const lastReportedRef = useRef(-1);
  onSeekRef.current = onSeek;

  const [videoUrl, setVideoUrl] = useState("");
  const [audioUrl, setAudioUrl] = useState("");
  const [currentTime, setCurrentTime] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);
  const [videoDuration, setVideoDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const nextVideoUrl = URL.createObjectURL(video);
    const nextAudioUrl = URL.createObjectURL(narration);
    setVideoUrl(nextVideoUrl);
    setAudioUrl(nextAudioUrl);
    setCurrentTime(0);
    setPlaying(false);
    return () => {
      cancelAnimationFrame(frameRef.current);
      URL.revokeObjectURL(nextVideoUrl);
      URL.revokeObjectURL(nextAudioUrl);
    };
  }, [video, narration]);

  useEffect(() => {
    if (!playing) {
      cancelAnimationFrame(frameRef.current);
      return;
    }
    const update = () => {
      const audio = audioRef.current;
      const visual = videoRef.current;
      if (!audio || !visual) return;

      const time = audio.currentTime;
      setCurrentTime(time);
      if (time - lastReportedRef.current >= 0.2 || time < lastReportedRef.current) {
        lastReportedRef.current = time;
        onSeekRef.current?.(time);
      }

      // Narration is the project clock. Hold the last decoded frame if video ends first.
      if (Number.isFinite(visual.duration) && visual.duration > 0 && time >= visual.duration) {
        visual.pause();
      }
      if (audio.ended) {
        visual.pause();
        setPlaying(false);
        return;
      }
      frameRef.current = requestAnimationFrame(update);
    };
    frameRef.current = requestAnimationFrame(update);
    return () => cancelAnimationFrame(frameRef.current);
  }, [playing]);

  function seek(time: number) {
    const audio = audioRef.current;
    const visual = videoRef.current;
    const target = Math.max(0, Math.min(audioDuration || time, time));
    if (audio) audio.currentTime = target;
    if (visual && Number.isFinite(visual.duration) && visual.duration > 0) {
      visual.currentTime = Math.min(target, Math.max(0, visual.duration - 0.04));
      if (target >= visual.duration) visual.pause();
      else if (playing) void visual.play().catch(() => undefined);
    }
    setCurrentTime(target);
    lastReportedRef.current = target;
    onSeekRef.current?.(target);
  }

  useEffect(() => {
    if (seekRequest) seek(seekRequest.time);
    // Seek only on an explicit request ID; clock updates do not feed this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seekRequest?.id]);

  async function togglePlayback() {
    const audio = audioRef.current;
    const visual = videoRef.current;
    if (!audio || !visual) return;

    if (playing) {
      audio.pause();
      visual.pause();
      setPlaying(false);
      return;
    }

    setError("");
    try {
      if (audio.ended || (audioDuration > 0 && audio.currentTime >= audioDuration)) {
        audio.currentTime = 0;
        visual.currentTime = 0;
      }
      const audioPlay = audio.play();
      const videoPlay = visual.currentTime < visual.duration
        ? visual.play()
        : Promise.resolve();
      await Promise.all([audioPlay, videoPlay]);
      setPlaying(true);
    } catch (cause) {
      audio.pause();
      visual.pause();
      setPlaying(false);
      setError(cause instanceof Error ? cause.message : "ไม่สามารถเล่นตัวอย่างได้");
    }
  }

  const active = captions.find(item => currentTime >= item.start && currentTime < item.end);

  return (
    <section className="auto-preview-card">
      <div className="auto-preview-heading">
        <div><b>ตัวอย่างวิดีโอก่อนส่งออก</b><small>เล่นภาพและเสียงจากไฟล์ต้นฉบับ</small></div>
        <small>{currentTime.toFixed(2)} / {audioDuration.toFixed(2)} วินาที</small>
      </div>
      <div className="auto-preview-stage">
        <video
          ref={videoRef}
          src={videoUrl}
          muted
          playsInline
          preload="metadata"
          onLoadedMetadata={event => setVideoDuration(event.currentTarget.duration || 0)}
        />
        {active && <div className="auto-preview-caption">{active.text}</div>}
      </div>
      <audio
        ref={audioRef}
        src={audioUrl}
        preload="metadata"
        onLoadedMetadata={event => setAudioDuration(event.currentTarget.duration || 0)}
        onEnded={() => {
          videoRef.current?.pause();
          setPlaying(false);
        }}
      />
      <div className="auto-preview-controls">
        <button type="button" className="auto-secondary" disabled={!audioDuration || !videoDuration} onClick={() => void togglePlayback()}>
          {playing ? "หยุดชั่วคราว" : "เล่นตัวอย่าง"}
        </button>
        <input
          type="range"
          aria-label="ตำแหน่งการเล่นตัวอย่าง"
          min={0}
          max={Math.max(audioDuration, 0.01)}
          step={0.01}
          value={Math.min(currentTime, audioDuration || 0)}
          disabled={!audioDuration}
          onChange={event => seek(Number(event.target.value))}
        />
      </div>
      {error && <p className="auto-warning" role="alert">{error}</p>}
      <small>เสียงพากย์ {audioDuration.toFixed(2)} วินาที · วิดีโอ {videoDuration.toFixed(2)} วินาที</small>
    </section>
  );
}
