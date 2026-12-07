import { useEffect, useState } from "react";
import { Navigate } from "react-router-dom";
import { getSessionAllowOffline } from "../../lib/offline";

type ProtectedRouteProps = {
    children: React.ReactNode
}

function ProtectedRoute({children }: ProtectedRouteProps) {
    const[loading, setLoading] = useState(true);
    const[isLoggedIn, setIsLoggedIn] = useState(false);

    useEffect(() => {
        async function checkSession() {
            // Offline, an expired sign-in still counts (lib/offline.ts).
            const session = await getSessionAllowOffline();

            setIsLoggedIn(!!session);
            setLoading(false);
        }

        checkSession();
    }, [])

    if (loading) {
        return <div className="p-6">Loading...</div>;
    }

    if (!isLoggedIn) {
        return <Navigate to="/login" />;
    }

    return children;

}

export default ProtectedRoute;