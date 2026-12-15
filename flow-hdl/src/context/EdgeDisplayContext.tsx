import React, {createContext, useContext, useState} from "react";

type TEdgeDisplayContext = {
    showParams: boolean
    setShowParams: (v: boolean) => void
    showNames: boolean
    setShowNames: (v: boolean) => void
    showTypes: boolean
    setShowTypes: (v: boolean) => void
    showPara: boolean
    setShowPara: (v: boolean) => void
    showSimValues: boolean
    setShowSimValues: (v: boolean) => void
    simValueMode: 'raw' | 'actual'
    setSimValueMode: (v: 'raw' | 'actual') => void
}

const EdgeDisplayContext = createContext<TEdgeDisplayContext>({
    showParams: true,
    setShowParams: () => {},
    showNames: true,
    setShowNames: () => {},
    showTypes: true,
    setShowTypes: () => {},
    showPara: true,
    setShowPara: () => {},
    showSimValues: true,
    setShowSimValues: () => {},
    simValueMode: 'raw',
    setSimValueMode: () => {},
});

export const EdgeDisplayProvider = ({children}: {children: React.ReactNode}) => {
    const [showParams, setShowParams] = useState(true);
    const [showNames, setShowNames] = useState(true);
    const [showTypes, setShowTypes] = useState(true);
    const [showPara, setShowPara] = useState(true);
    const [showSimValues, setShowSimValues] = useState(true);
    const [simValueMode, setSimValueMode] = useState<'raw' | 'actual'>('raw');

    return (
        <EdgeDisplayContext.Provider value={{showParams, setShowParams, showNames, setShowNames, showTypes, setShowTypes, showPara, setShowPara, showSimValues, setShowSimValues, simValueMode, setSimValueMode}}>
            {children}
        </EdgeDisplayContext.Provider>
    );
};

export const useEdgeDisplay = () => useContext(EdgeDisplayContext);
