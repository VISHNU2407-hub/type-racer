import React from 'react';

export function ConfettiCanvas({
  finished,
  width,
  height,
}: {
  finished: boolean;
  width: number;
  height: number;
}) {
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const animationId = React.useRef<number | null>(null);

  React.useEffect(() => {
    if (!finished) return;

    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    canvas.width = width;
    canvas.height = height;

    const colors = ['#00d4aa', '#ff6b6b', '#feca57', '#48d0b0', '#ffe66d'];
    const particleCount = 100;
    const particlesArray: Array<{
      x: number;
      y: number;
      width: number;
      height: number;
      color: string;
      velocityX: number;
      velocityY: number;
      rotation: number;
      rotationSpeed: number;
    }> = [];

    for (let i = 0; i < particleCount; i++) {
      particlesArray.push({
        x: Math.random() * width,
        y: Math.random() * height * 0.5,
        width: Math.random() * 10 + 5,
        height: Math.random() * 10 + 5,
        color: colors[Math.floor(Math.random() * colors.length)],
        velocityX: (Math.random() - 0.5) * 16,
        velocityY: Math.random() * 10 + 2,
        rotation: Math.random() * 360,
        rotationSpeed: (Math.random() - 0.5) * 0.3,
      });
    }

    let animationFrame = 0;

    function animate() {
      animationFrame++;
      if (!ctx) return;
      ctx.clearRect(0, 0, width, height);

      particlesArray.forEach((particle) => {
        particle.x += particle.velocityX * (1 - animationFrame / 140);
        particle.y += particle.velocityY;
        particle.rotation += particle.rotationSpeed;

        ctx.save();
        ctx.translate(particle.x + particle.width / 2, particle.y + particle.height / 2);
        ctx.rotate(particle.rotation);
        ctx.fillStyle = particle.color;
        ctx.fillRect(-particle.width / 2, -particle.height / 2, particle.width, particle.height);
        ctx.restore();
      });

      if (animationFrame < 120) {
        animationId.current = requestAnimationFrame(animate);
      }
    }

    animate();

    return () => {
      if (animationId.current !== null) {
        cancelAnimationFrame(animationId.current);
      }
    };
  }, [finished, width, height]);

  if (!finished) return null;

  return (
    <canvas
      ref={canvasRef}
      width={width}
      height={height}
      style={{ position: 'fixed', inset: 0, pointerEvents: 'none', zIndex: 50 }}
    />
  );
}
