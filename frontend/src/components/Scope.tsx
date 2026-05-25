import React, { useRef, useEffect } from "react";

/**
 * Scope – simple canvas oscilloscope that renders faux audio data
 * (placeholder until backend streams real PCM over WebSocket).
 */

const Scope: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d")!;
    let frame = 0;

    const draw = () => {
      const { width, height } = canvas;
      ctx.fillStyle = "#0d1117";
      ctx.fillRect(0, 0, width, height);
      ctx.strokeStyle = "#f3b53f";
      ctx.lineWidth = 2;
      ctx.beginPath();

      for (let x = 0; x < width; x++) {
        const t = (x / width) * Math.PI * 2;
        const y = Math.sin(t * 2 + frame * 0.05) * 0.4 + Math.sin(t * 3 + frame * 0.1) * 0.2;
        const py = height / 2 - y * (height / 2 - 4);
        if (x === 0) ctx.moveTo(x, py);
        else ctx.lineTo(x, py);
      }
      ctx.stroke();
      frame += 1;
      requestAnimationFrame(draw);
    };
    draw();
  }, []);

  return <canvas ref={canvasRef} className="w-full h-full bg-zinc-950 rounded-xl border border-zinc-700" />;
};

export default Scope;
