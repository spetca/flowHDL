import React, {useEffect, useState} from "react";
import {emitter} from "../../events/Emitter.ts";

type TToast = {
    id: number
    message: string
    type: "error" | "warning" | "info"
}

const Toast = () => {
    const [toasts, setToasts] = useState<TToast[]>([]);

    useEffect(() => {
        const handler = ({message, type}: {message: string, type: TToast["type"]}) => {
            const id = Date.now();
            setToasts(prev => [...prev, {id, message, type}]);
            setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), 4000);
        };

        emitter.on("toast", handler as any);
        return () => emitter.off("toast", handler as any);
    }, []);

    if (toasts.length === 0) return null;

    return (
        <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm">
            {toasts.map(toast => (
                <div
                    key={toast.id}
                    className={`px-4 py-3 rounded-lg shadow-lg text-sm text-white flex items-start gap-2 ${
                        toast.type === "error" ? "bg-red-600" :
                        toast.type === "warning" ? "bg-yellow-500" :
                        "bg-gray-700"
                    }`}
                >
                    <span className="flex-1">{toast.message}</span>
                    <button
                        onClick={() => setToasts(prev => prev.filter(t => t.id !== toast.id))}
                        className="opacity-70 hover:opacity-100 ml-1 leading-none"
                    >
                        ✕
                    </button>
                </div>
            ))}
        </div>
    );
};

export default Toast;
